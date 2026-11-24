// Receivables and payables (Phase 4, D-117): aging per party, statements of account, the open documents and
// on-account money the payment form allocates against, and Settings -> Sales (credit-limit mode, D-41).
// Read-only except the setting. Amounts come from packages/stock-engine balances.ts.
import { sql, type TenantTx } from '@ezitrd/db';
import { aging, statement, type PartyKind } from '@ezitrd/stock-engine';
import {
  agingQuery,
  D,
  dec,
  money,
  statementQuery,
  updateSalesSettingsBody,
  uuid,
  type Dec,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../http/errors';
import { route, type Ctx, type RouteDef } from '../http/route';
import { engineCtx, tenantToday } from '../services/documents';

const idParams = z.object({ id: uuid });
const BUCKETS = [
  'current',
  'd1_30',
  'd31_60',
  'd61_90',
  'd90_plus',
  'unapplied',
  'total',
  'overdue',
] as const;

async function agingReport(ctx: Ctx<unknown, { asOf?: string }, unknown>, kind: PartyKind) {
  const asOf = ctx.query.asOf ?? (await tenantToday(ctx.trx, ctx.tenant.id));
  const rows = await aging(engineCtx(ctx), kind, asOf);
  const totals = Object.fromEntries(
    BUCKETS.map((b) => [b, money(rows.reduce((s: Dec, r) => s.plus(r[b]), new D(0)))]),
  ) as Record<(typeof BUCKETS)[number], string>;
  return { asOf, rows, totals };
}

async function partyExists(trx: TenantTx, tenantId: string, kind: PartyKind, id: string) {
  const row = await trx
    .selectFrom(kind)
    .select(['id', 'name'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

async function statementOf(ctx: Ctx<{ id: string }, { from: string; to: string }, unknown>, kind: PartyKind) {
  const { trx, tenant, params, query } = ctx;
  const party = await partyExists(trx, tenant.id, kind, params.id);
  if (query.from > query.to) throw badRequest('"From" must be on or before "to"', { field: 'from' });
  const s = await statement(engineCtx(ctx), kind, params.id, query.from, query.to);
  return { party: { id: party.id, name: party.name }, from: query.from, to: query.to, ...s };
}

/** Posted documents that still owe money (oldest due first) and payments with money on account. */
async function openItems(ctx: Ctx<{ id: string }, unknown, unknown>, kind: PartyKind) {
  const { trx, tenant, params } = ctx;
  const party = await partyExists(trx, tenant.id, kind, params.id);
  const k =
    kind === 'customer'
      ? { doc: 'sale', date: 'sale_date', total: 'grand_total', party: 'customer_id', dir: 'in' }
      : {
          doc: 'purchase',
          date: 'purchase_date',
          total: 'vendor_payable_total',
          party: 'vendor_id',
          dir: 'out',
        };
  const { rows: docs } = await sql<{
    id: string;
    number: string;
    date: string;
    due_date: string | null;
    total: string;
    outstanding: string;
  }>`
    SELECT id, number, ${sql.ref(k.date)}::text AS date, due_date::text AS due_date, ${sql.ref(k.total)}::text AS total,
           (${sql.ref(k.total)} - paid_total - credited_total)::text AS outstanding
    FROM ${sql.table(k.doc)}
    WHERE tenant_id = ${tenant.id} AND ${sql.ref(k.party)} = ${params.id} AND status = 'posted'
      AND ${sql.ref(k.total)} - paid_total - credited_total > 0
    ORDER BY coalesce(due_date, ${sql.ref(k.date)}), ${sql.ref(k.date)}, number`.execute(trx);
  const { rows: pays } = await sql<{
    id: string;
    number: string;
    date: string;
    amount: string;
    unallocated: string;
  }>`
    SELECT p.id, p.number, p.payment_date::text AS date, p.amount::text AS amount,
           (p.amount - coalesce((SELECT sum(a.amount) FROM payment_allocation a
                                  WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id), 0))::text AS unallocated
    FROM payment p
    WHERE p.tenant_id = ${tenant.id} AND ${sql.ref(`p.${k.party}`)} = ${params.id} AND p.direction = ${k.dir}
      AND p.status = 'posted'
    ORDER BY p.payment_date, p.number`.execute(trx);
  return {
    party: { id: party.id, name: party.name },
    documents: docs.map((d) => ({
      id: d.id,
      number: d.number,
      date: d.date,
      dueDate: d.due_date,
      total: money(d.total),
      outstanding: money(d.outstanding),
    })),
    onAccount: pays
      .filter((p) => dec(p.unallocated).greaterThan(0))
      .map((p) => ({
        id: p.id,
        number: p.number,
        date: p.date,
        amount: money(p.amount),
        unallocated: money(p.unallocated),
      })),
  };
}

export const receivableRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/receivables',
    auth: 'user',
    permission: 'reports.view',
    query: agingQuery,
    handler: (ctx) => agingReport(ctx, 'customer'),
  }),
  route({
    method: 'GET',
    url: '/api/payables',
    auth: 'user',
    permission: 'reports.view',
    query: agingQuery,
    handler: (ctx) => agingReport(ctx, 'vendor'),
  }),
  route({
    method: 'GET',
    url: '/api/customers/:id/statement',
    auth: 'user',
    permission: 'reports.view',
    params: idParams,
    query: statementQuery,
    idOf: 'customer',
    handler: (ctx) => statementOf(ctx, 'customer'),
  }),
  route({
    method: 'GET',
    url: '/api/vendors/:id/statement',
    auth: 'user',
    permission: 'reports.view',
    params: idParams,
    query: statementQuery,
    idOf: 'vendor',
    handler: (ctx) => statementOf(ctx, 'vendor'),
  }),
  route({
    method: 'GET',
    url: '/api/customers/:id/open-items',
    auth: 'user',
    permission: 'payments.view',
    params: idParams,
    idOf: 'customer',
    handler: (ctx) => openItems(ctx, 'customer'),
  }),
  route({
    method: 'GET',
    url: '/api/vendors/:id/open-items',
    auth: 'user',
    permission: 'payments.view',
    params: idParams,
    idOf: 'vendor',
    handler: (ctx) => openItems(ctx, 'vendor'),
  }),

  route({
    method: 'GET',
    url: '/api/settings/sales',
    auth: 'user',
    permission: 'settings.manage',
    async handler({ trx, tenant }) {
      const t = await trx
        .selectFrom('tenant')
        .select('block_over_credit_limit')
        .where('id', '=', tenant.id)
        .executeTakeFirstOrThrow();
      return { blockOverCreditLimit: t.block_over_credit_limit };
    },
  }),
  route({
    method: 'PATCH',
    url: '/api/settings/sales',
    auth: 'user',
    permission: 'settings.manage',
    body: updateSalesSettingsBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const before = await trx
        .selectFrom('tenant')
        .select('block_over_credit_limit')
        .where('id', '=', tenant.id)
        .executeTakeFirstOrThrow();
      await trx
        .updateTable('tenant')
        .set({ block_over_credit_limit: body.blockOverCreditLimit })
        .where('id', '=', tenant.id)
        .execute();
      await ctx.audit({
        action: 'settings.sales_update',
        entityType: 'tenant',
        entityId: tenant.id,
        before: { blockOverCreditLimit: before.block_over_credit_limit },
        after: { blockOverCreditLimit: body.blockOverCreditLimit },
      });
      return { blockOverCreditLimit: body.blockOverCreditLimit };
    },
  }),
];
