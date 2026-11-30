// Phase 5 (Insight) routes: dashboard widgets by permission (D-51), reports (fast movers, ABC, slow/dead stock),
// notifications (list, unread count, mark read) and Settings -> Reminders. Read-only except read marks and
// the reminder settings. The queries live in packages/api/src/insight.
import { sql } from '@ezitrd/db';
import { aging } from '@ezitrd/stock-engine';
import {
  abcQuery,
  D,
  DASHBOARD_PERIODS,
  dashboardQuery,
  type DashboardDays,
  DUE_REMINDER_KINDS,
  fastMoversQuery,
  MAX_REPORT_DAYS,
  money,
  notificationsQuery,
  qty,
  slowStockQuery,
  updateRemindersBody,
  uuid,
  type Dec,
  type PermissionKey,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../http/errors';
import { route, type Ctx, type RouteDef } from '../http/route';
import {
  abcAnalysis,
  addDays,
  fastMovers,
  periodDays,
  salesPeriod,
  slowStock,
  stockValue,
} from '../insight/reports';
import {
  loadRules,
  openOrders,
  stockAlerts,
  syncReminders,
  visibleNotifications,
} from '../insight/reminders';
import { canSeeCost, engineCtx, tenantToday } from '../services/documents';

const idParams = z.object({ id: uuid });

/** Default report periods (D-139): fast movers 30 days, ABC 90 days, both ending today. ESTIMATED. */
const DEFAULT_DAYS = { fastMovers: 30, abc: 90 };

async function period(ctx: Ctx<unknown, { from?: string; to?: string }, unknown>, defaultDays: number) {
  const to = ctx.query.to ?? (await tenantToday(ctx.trx, ctx.tenant.id));
  const from = ctx.query.from ?? addDays(to, -(defaultDays - 1));
  if (from > to) throw badRequest('"From" must be on or before "to"', { field: 'from' });
  if (periodDays(from, to) > MAX_REPORT_DAYS)
    throw badRequest(`A report covers at most ${MAX_REPORT_DAYS} days`, { field: 'from' });
  return { from, to };
}

const has = (ctx: Ctx<unknown, unknown, unknown>, ...p: PermissionKey[]) =>
  p.every((k) => ctx.user!.permissions.has(k));

async function dashboard(ctx: Ctx<unknown, z.infer<typeof dashboardQuery>, unknown>) {
  const { trx, tenant } = ctx;
  const today = await tenantToday(trx, tenant.id);
  const out: Record<string, unknown> = {};

  if (has(ctx, 'payments.view', 'customers.view')) {
    const rows = await aging(engineCtx(ctx), 'customer', today);
    const sum = (f: (r: (typeof rows)[number]) => string) =>
      money(rows.reduce((s: Dec, r) => s.plus(f(r)), new D(0)));
    out.cashToCollect = {
      total: sum((r) => r.total),
      overdue: sum((r) => r.overdue),
      customers: rows.filter((r) => new D(r.total).greaterThan(0)).length,
      overdueCustomers: rows.filter((r) => new D(r.overdue).greaterThan(0)).length,
      top: [...rows]
        .filter((r) => new D(r.total).greaterThan(0))
        .sort((a, b) => new D(b.total).comparedTo(a.total) || a.name.localeCompare(b.name))
        .slice(0, 5)
        .map((r) => ({ id: r.partyId, name: r.name, total: r.total, overdue: r.overdue })),
    };
  }

  if (has(ctx, 'payments.view', 'vendors.view')) {
    const { rows } = await sql<{ total: string; overdue: string; vendors: number }>`
      SELECT coalesce(sum(vendor_payable_total - paid_total - credited_total), 0)::text AS total,
             coalesce(sum(vendor_payable_total - paid_total - credited_total)
                      FILTER (WHERE coalesce(due_date, purchase_date) < ${today}::date), 0)::text AS overdue,
             count(DISTINCT vendor_id)::int AS vendors
      FROM purchase
      WHERE tenant_id = ${tenant.id} AND status = 'posted' AND vendor_payable_total - paid_total - credited_total > 0
        AND coalesce(due_date, purchase_date) <= ${addDays(today, 7)}::date`.execute(trx);
    out.payablesDue = {
      days: 7,
      total: money(rows[0]!.total),
      overdue: money(rows[0]!.overdue),
      vendors: rows[0]!.vendors,
    };
  }

  if (has(ctx, 'sales.view')) {
    const days = ctx.query.days as DashboardDays;
    const sales = await salesPeriod(trx, tenant.id, {
      to: today,
      days,
      bucketDays: DASHBOARD_PERIODS[days],
      withSellers: has(ctx, 'reports.view'),
    });
    out.sales = sales;
    if (has(ctx, 'reports.cost_margin')) {
      const { rows } = await sql<{ cogs: string }>`
        SELECT coalesce(sum(cogs_total), 0)::text AS cogs
        FROM sale WHERE tenant_id = ${tenant.id} AND status = 'posted'
          AND sale_date BETWEEN ${sales.from}::date AND ${today}::date`.execute(trx);
      const net = new D(sales.total);
      const margin = net.minus(rows[0]!.cogs);
      out.grossMargin = {
        revenue: money(net),
        cost: money(rows[0]!.cogs),
        margin: money(margin),
        pct: net.isZero() ? null : margin.times(100).div(net).toDecimalPlaces(1, D.ROUND_HALF_UP).toFixed(1),
      };
    }
  }

  if (has(ctx, 'stock.view')) {
    const alerts = await stockAlerts(trx, tenant.id);
    const isOut = (q: string) => new D(q).isZero();
    out.stockAlerts = {
      outOfStock: alerts.filter((a) => isOut(a.onHand)).length,
      belowMinimum: alerts.filter((a) => !isOut(a.onHand)).length,
      rows: alerts.slice(0, 10).map((a) => ({
        item: { id: a.itemId, sku: a.sku, name: a.itemName },
        store: { id: a.storeId, name: a.storeName },
        onHand: qty(a.onHand),
        minQty: a.minQty === null ? null : qty(a.minQty),
      })),
    };
  }

  if (has(ctx, 'reports.view')) {
    const fm = await fastMovers(trx, tenant.id, {
      from: addDays(today, -29),
      to: today,
      limit: 5,
      withCost: false,
    });
    out.fastMovers = {
      from: fm.from,
      to: fm.to,
      rows: fm.rows.map((r) => ({ item: r.item, netQty: r.netQty })),
    };
  }

  if (has(ctx, 'orders.view')) {
    const orders = await openOrders(trx, tenant.id);
    out.deliveries = {
      count: orders.length,
      rows: orders.slice(0, 5).map((o) => ({
        id: o.id,
        number: o.number,
        vendor: o.vendorName,
        expected: o.expected,
        ordered: qty(o.ordered),
        received: qty(o.received),
        overdue: o.expected !== null && o.expected < today,
      })),
    };
  }

  if (has(ctx, 'reports.cost_margin')) out.stockValue = await stockValue(trx, tenant.id);
  return out;
}

function ruleView(r: Awaited<ReturnType<typeof loadRules>>[number]) {
  return {
    kind: r.kind,
    isActive: r.isActive,
    inApp: r.inApp,
    email: r.email,
    ...(r.daysBeforeDue === null ? {} : { daysBeforeDue: r.daysBeforeDue }),
  };
}

export const insightRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/dashboard',
    auth: 'user',
    permission: 'dashboard.view',
    query: dashboardQuery,
    handler: dashboard,
  }),

  route({
    method: 'GET',
    url: '/api/reports/fast-movers',
    auth: 'user',
    permission: 'reports.view',
    query: fastMoversQuery,
    async handler(ctx) {
      const p = await period(ctx, DEFAULT_DAYS.fastMovers);
      return fastMovers(ctx.trx, ctx.tenant.id, {
        ...p,
        storeId: ctx.query.storeId,
        limit: ctx.query.limit,
        withCost: canSeeCost(ctx.user),
      });
    },
  }),
  route({
    method: 'GET',
    url: '/api/reports/abc',
    auth: 'user',
    permission: 'reports.view',
    query: abcQuery,
    async handler(ctx) {
      const p = await period(ctx, DEFAULT_DAYS.abc);
      return abcAnalysis(ctx.trx, ctx.tenant.id, { ...p, storeId: ctx.query.storeId });
    },
  }),
  route({
    method: 'GET',
    url: '/api/reports/slow-stock',
    auth: 'user',
    permission: 'reports.view',
    query: slowStockQuery,
    async handler(ctx) {
      const { slowDays, deadDays, storeId } = ctx.query;
      if (deadDays <= slowDays)
        throw badRequest('"Dead after" must be more days than "slow after"', { field: 'deadDays' });
      return slowStock(ctx.trx, ctx.tenant.id, {
        today: await tenantToday(ctx.trx, ctx.tenant.id),
        storeId,
        slowDays,
        deadDays,
        withCost: canSeeCost(ctx.user),
      });
    },
  }),

  route({
    method: 'GET',
    url: '/api/notifications',
    auth: 'user',
    permission: 'signed-in',
    query: notificationsQuery,
    async handler({ trx, tenant, user, query }) {
      const list = await visibleNotifications(trx, tenant.id, user!, {
        channel: 'in_app',
        unreadOnly: query.unread === 'true',
        limit: 200,
      });
      return { notifications: list };
    },
  }),
  route({
    method: 'GET',
    url: '/api/notifications/count',
    auth: 'user',
    permission: 'signed-in',
    async handler({ trx, tenant, user }) {
      const list = await visibleNotifications(trx, tenant.id, user!, { channel: 'in_app', unreadOnly: true });
      return { unread: list.length };
    },
  }),
  route({
    method: 'POST',
    url: '/api/notifications/:id/read',
    auth: 'user',
    permission: 'signed-in',
    params: idParams,
    idOf: 'notification',
    allowWhenReadOnly: true, // a read mark is screen state, not business data (not audited either, D-137)
    async handler({ trx, tenant, user, params }) {
      const [n] = await visibleNotifications(trx, tenant.id, user!, { channel: 'in_app', id: params.id });
      if (!n) throw notFound();
      await trx
        .insertInto('notification_read')
        .values({ tenant_id: tenant.id, notification_id: n.id, user_id: user!.id })
        .onConflict((oc) => oc.doNothing())
        .execute();
    },
  }),
  route({
    method: 'POST',
    url: '/api/notifications/read-all',
    auth: 'user',
    permission: 'signed-in',
    allowWhenReadOnly: true,
    async handler({ trx, tenant, user }) {
      const list = await visibleNotifications(trx, tenant.id, user!, { channel: 'in_app', unreadOnly: true });
      if (list.length === 0) return;
      await trx
        .insertInto('notification_read')
        .values(list.map((n) => ({ tenant_id: tenant.id, notification_id: n.id, user_id: user!.id })))
        .onConflict((oc) => oc.doNothing())
        .execute();
    },
  }),

  route({
    method: 'GET',
    url: '/api/settings/reminders',
    auth: 'user',
    permission: 'reminders.manage',
    async handler({ trx, tenant }) {
      return { rules: (await loadRules(trx, tenant.id)).map(ruleView) };
    },
  }),
  route({
    method: 'PATCH',
    url: '/api/settings/reminders',
    auth: 'user',
    permission: 'reminders.manage',
    body: updateRemindersBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const before = (await loadRules(trx, tenant.id)).map(ruleView);
      for (const change of body.rules) {
        const cur = before.find((r) => r.kind === change.kind)!;
        if (change.daysBeforeDue !== undefined && !DUE_REMINDER_KINDS.includes(change.kind))
          throw badRequest('Only due-date reminders have "days before due"', { field: 'daysBeforeDue' });
        const inApp = change.inApp ?? cur.inApp;
        const email = change.email ?? cur.email;
        const channels = [...(inApp ? ['in_app'] : []), ...(email ? ['email'] : [])];
        const params =
          cur.daysBeforeDue === undefined
            ? {}
            : { days_before_due: change.daysBeforeDue ?? cur.daysBeforeDue };
        await trx
          .insertInto('reminder_rule')
          .values({
            tenant_id: tenant.id,
            kind: change.kind,
            is_active: change.isActive ?? cur.isActive,
            channels,
            params: JSON.stringify(params),
          })
          .onConflict((oc) =>
            oc.columns(['tenant_id', 'kind']).doUpdateSet((eb) => ({
              is_active: eb.ref('excluded.is_active'),
              channels: eb.ref('excluded.channels'),
              params: eb.ref('excluded.params'),
            })),
          )
          .execute();
      }
      const after = (await loadRules(trx, tenant.id)).map(ruleView);
      await ctx.audit({
        action: 'settings.reminders_update',
        entityType: 'tenant',
        entityId: tenant.id,
        before: { rules: before },
        after: { rules: after },
      });
      // Turning a rule off (or changing "days before due") takes effect now, not at the next job run.
      await syncReminders(trx, tenant.id);
      return { rules: after };
    },
  }),
];
