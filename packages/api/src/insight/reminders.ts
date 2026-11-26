// Reminders engine (Phase 5, D-137). A reminder is an EPISODE of a condition:
//   - the job evaluates every active rule of ONE tenant inside withTenant (RLS on) and builds the set of
//     conditions that are true now, each with a dedupe key;
//   - a condition without an open notification opens one (insert); an open one is kept and only its text is
//     refreshed (an amount after a part payment), so it fires ONCE;
//   - an open notification whose condition is no longer true (paid, restocked, rule turned off) gets resolved_at;
//   - the same condition later is a new episode (the dedupe key is unique only among open rows, migration 0019).
// Who sees a reminder depends on its kind (KIND_PERMISSIONS), checked on the server for the list, the count,
// marking read and the digest.
import { sql, type TenantTx } from '@ezitrd/db';
import {
  DUE_REMINDER_KINDS,
  formatEthiopian,
  money,
  REMINDER_KINDS,
  type PermissionKey,
  type ReminderKind,
} from '@ezitrd/shared';
import { addDays } from './reports';

export const KIND_PERMISSIONS: Record<ReminderKind, readonly PermissionKey[]> = {
  cash_collection: ['payments.view', 'customers.view'],
  payable_due: ['payments.view', 'vendors.view'],
  min_stock: ['stock.view'],
  out_of_stock: ['stock.view'],
  po_overdue: ['orders.view'],
};

export function visibleKinds(perms: ReadonlySet<PermissionKey>): ReminderKind[] {
  return REMINDER_KINDS.filter((k) => KIND_PERMISSIONS[k].every((p) => perms.has(p)));
}

export const KIND_LABELS: Record<ReminderKind, string> = {
  cash_collection: 'Cash to collect',
  payable_due: 'Payments due to vendors',
  min_stock: 'Low stock (at or below minimum)',
  out_of_stock: 'Out of stock',
  po_overdue: 'Deliveries overdue',
};

/** Default "days before due" when a rule has none (the 0008 defaults are 3). */
const DEFAULT_DAYS_BEFORE_DUE = 3;

export interface ReminderRule {
  kind: ReminderKind;
  isActive: boolean;
  inApp: boolean;
  email: boolean;
  daysBeforeDue: number | null;
}

export async function loadRules(trx: TenantTx, tenantId: string): Promise<ReminderRule[]> {
  const rows = await trx
    .selectFrom('reminder_rule')
    .select(['kind', 'is_active', 'channels', 'params'])
    .where('tenant_id', '=', tenantId)
    .where('kind', 'in', [...REMINDER_KINDS])
    .execute();
  const by = new Map(rows.map((r) => [r.kind, r]));
  // A tenant without a row for a kind (should not happen: 0008 seeds them) gets the default: on, both channels.
  return REMINDER_KINDS.map((kind) => {
    const r = by.get(kind);
    const params = (r?.params ?? {}) as { days_before_due?: number };
    const channels = r?.channels ?? ['in_app', 'email'];
    return {
      kind,
      isActive: r?.is_active ?? true,
      inApp: channels.includes('in_app'),
      email: channels.includes('email'),
      daysBeforeDue: DUE_REMINDER_KINDS.includes(kind)
        ? (params.days_before_due ?? DEFAULT_DAYS_BEFORE_DUE)
        : null,
    };
  });
}

interface Condition {
  kind: ReminderKind;
  key: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  entityType: 'sale' | 'purchase' | 'item' | 'purchase_order';
  entityId: string;
}

/** 1234567.5 -> "1,234,567.50" */
export function fmtMoney(v: string): string {
  const [i, f] = money(v).split('.');
  return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${f}`;
}
/** Quantity without trailing zeros: "25.000" -> "25", "2.500" -> "2.5". */
export const fmtQty = (v: string) => v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

async function tenantInfo(trx: TenantTx, tenantId: string, today?: string) {
  const t = await trx
    .selectFrom('tenant')
    .select(['calendar_pref', sql<string>`(now() AT TIME ZONE timezone)::date::text`.as('today')])
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  const fmtDate = (iso: string) => (t.calendar_pref === 'ethiopian' ? formatEthiopian(iso) : iso);
  return { today: today ?? t.today, fmtDate };
}

type Fmt = (iso: string) => string;

async function dueConditions(
  trx: TenantTx,
  tenantId: string,
  kind: 'cash_collection' | 'payable_due',
  today: string,
  daysBefore: number,
  fmtDate: Fmt,
): Promise<Condition[]> {
  const k =
    kind === 'cash_collection'
      ? { doc: 'sale', party: 'customer', partyId: 'customer_id', date: 'sale_date', total: 'grand_total' }
      : {
          doc: 'purchase',
          party: 'vendor',
          partyId: 'vendor_id',
          date: 'purchase_date',
          total: 'vendor_payable_total',
        };
  const { rows } = await sql<{ id: string; number: string; party: string; due: string; outstanding: string }>`
    SELECT d.id, d.number, p.name AS party, coalesce(d.due_date, ${sql.ref(`d.${k.date}`)})::text AS due,
           (${sql.ref(`d.${k.total}`)} - d.paid_total - d.credited_total)::text AS outstanding
    FROM ${sql.table(k.doc)} d
    JOIN ${sql.table(k.party)} p ON p.tenant_id = d.tenant_id AND p.id = ${sql.ref(`d.${k.partyId}`)}
    WHERE d.tenant_id = ${tenantId} AND d.status = 'posted'
      AND ${sql.ref(`d.${k.total}`)} - d.paid_total - d.credited_total > 0
      AND coalesce(d.due_date, ${sql.ref(`d.${k.date}`)}) <= ${addDays(today, daysBefore)}::date`.execute(
    trx,
  );
  return rows.map((r) => {
    const overdue = r.due < today;
    const verb = kind === 'cash_collection' ? 'still to collect' : 'still to pay';
    return {
      kind,
      key: `${kind}:${r.id}:${overdue ? 'overdue' : 'soon'}`,
      severity: overdue ? 'warning' : 'info',
      title: `${r.number} ${overdue ? 'overdue' : 'due soon'}: ${r.party}`,
      body: `ETB ${fmtMoney(r.outstanding)} ${verb}, due ${fmtDate(r.due)}.`,
      entityType: kind === 'cash_collection' ? 'sale' : 'purchase',
      entityId: r.id,
    };
  });
}

export interface StockAlertRow {
  itemId: string;
  sku: string;
  itemName: string;
  storeId: string;
  storeName: string;
  onHand: string;
  minQty: string | null;
}

/** Out of stock (nothing left of an item the store has held or has a minimum for) and low stock: at or below
 *  the store's minimum (the item form promises a warning when stock "falls to the minimum"). */
export async function stockAlerts(trx: TenantTx, tenantId: string): Promise<StockAlertRow[]> {
  const { rows } = await sql<{
    item_id: string;
    sku: string;
    item_name: string;
    store_id: string;
    store_name: string;
    on_hand: string;
    min_qty: string | null;
  }>`
    WITH oh AS (
      SELECT item_id, store_id, sum(qty_on_hand) AS qty FROM stock_balance
      WHERE tenant_id = ${tenantId} GROUP BY item_id, store_id
    ), pairs AS (
      SELECT item_id, store_id FROM oh
      UNION SELECT item_id, store_id FROM item_store_reorder WHERE tenant_id = ${tenantId} AND min_qty > 0
    )
    SELECT p.item_id, i.sku, i.name AS item_name, p.store_id, st.name AS store_name,
           coalesce(oh.qty, 0)::text AS on_hand, r.min_qty::text AS min_qty
    FROM pairs p
    JOIN item i ON i.tenant_id = ${tenantId} AND i.id = p.item_id AND i.is_active
    JOIN store st ON st.tenant_id = ${tenantId} AND st.id = p.store_id AND st.is_active
    LEFT JOIN oh ON oh.item_id = p.item_id AND oh.store_id = p.store_id
    LEFT JOIN item_store_reorder r ON r.tenant_id = ${tenantId} AND r.item_id = p.item_id AND r.store_id = p.store_id
                                  AND r.min_qty > 0
    WHERE coalesce(oh.qty, 0) = 0 OR coalesce(oh.qty, 0) <= r.min_qty
    ORDER BY coalesce(oh.qty, 0) = 0 DESC, i.name, st.name, p.item_id, p.store_id`.execute(trx);
  return rows.map((r) => ({
    itemId: r.item_id,
    sku: r.sku,
    itemName: r.item_name,
    storeId: r.store_id,
    storeName: r.store_name,
    onHand: r.on_hand,
    minQty: r.min_qty,
  }));
}

export interface OpenOrderRow {
  id: string;
  number: string;
  vendorName: string;
  expected: string | null;
  ordered: string;
  received: string;
}

/** Sent or partly received purchase orders, earliest expected delivery first. */
export async function openOrders(
  trx: TenantTx,
  tenantId: string,
  onlyOverdueBefore?: string,
): Promise<OpenOrderRow[]> {
  const { rows } = await sql<{
    id: string;
    number: string;
    vendor_name: string;
    expected: string | null;
    ordered: string;
    received: string;
  }>`
    SELECT o.id, o.number, v.name AS vendor_name, o.expected_delivery_date::text AS expected,
           sum(l.qty_ordered)::text AS ordered, sum(l.qty_received)::text AS received
    FROM purchase_order o
    JOIN vendor v ON v.tenant_id = o.tenant_id AND v.id = o.vendor_id
    JOIN purchase_order_line l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
    WHERE o.tenant_id = ${tenantId} AND o.status IN ('sent', 'partially_received')
      ${onlyOverdueBefore ? sql`AND o.expected_delivery_date < ${onlyOverdueBefore}::date` : sql``}
    GROUP BY o.id, o.number, v.name, o.expected_delivery_date
    ORDER BY o.expected_delivery_date NULLS LAST, o.number`.execute(trx);
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    vendorName: r.vendor_name,
    expected: r.expected,
    ordered: r.ordered,
    received: r.received,
  }));
}

async function conditions(
  trx: TenantTx,
  tenantId: string,
  rules: ReminderRule[],
  today: string,
  fmtDate: Fmt,
) {
  const on = (k: ReminderKind) => rules.find((r) => r.kind === k)!;
  const out: Condition[] = [];
  for (const kind of ['cash_collection', 'payable_due'] as const) {
    const r = on(kind);
    if (r.isActive)
      out.push(...(await dueConditions(trx, tenantId, kind, today, r.daysBeforeDue ?? 0, fmtDate)));
  }
  if (on('min_stock').isActive || on('out_of_stock').isActive) {
    for (const a of await stockAlerts(trx, tenantId)) {
      const out0 = a.onHand.replace(/[0.]/g, '') === '';
      const kind = out0 ? 'out_of_stock' : 'min_stock';
      if (!on(kind).isActive) continue;
      out.push({
        kind,
        key: `${kind}:${a.itemId}:${a.storeId}`,
        severity: out0 ? 'critical' : 'warning',
        title: `${out0 ? 'Out of stock' : 'Low stock'}: ${a.itemName} (${a.storeName})`,
        body: out0
          ? `None left in ${a.storeName}.`
          : `${fmtQty(a.onHand)} on hand, minimum ${fmtQty(a.minQty ?? '0')}.`,
        entityType: 'item',
        entityId: a.itemId,
      });
    }
  }
  if (on('po_overdue').isActive) {
    for (const o of await openOrders(trx, tenantId, today)) {
      out.push({
        kind: 'po_overdue',
        key: `po_overdue:${o.id}`,
        severity: 'warning',
        title: `Delivery overdue: ${o.number} from ${o.vendorName}`,
        body: `${fmtQty(o.received)} of ${fmtQty(o.ordered)} received, expected ${fmtDate(o.expected!)}.`,
        entityType: 'purchase_order',
        entityId: o.id,
      });
    }
  }
  return out;
}

export interface SyncResult {
  opened: number;
  resolved: number;
  open: number;
}

/**
 * Brings one tenant's reminders up to date. Runs inside withTenant (the caller's transaction).
 * `today` overrides the tenant's local date (tests: "three days later").
 */
export async function syncReminders(
  trx: TenantTx,
  tenantId: string,
  opts: { today?: string } = {},
): Promise<SyncResult> {
  // Two runs for the same tenant at once (two server processes) would only race on the unique index; the lock
  // makes the second one wait and then find nothing to do.
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`reminders:${tenantId}`}))`.execute(trx);
  const { today, fmtDate } = await tenantInfo(trx, tenantId, opts.today);
  const rules = await loadRules(trx, tenantId);
  const conds = await conditions(trx, tenantId, rules, today, fmtDate);

  let opened = 0;
  for (let i = 0; i < conds.length; i += 500) {
    const chunk = conds.slice(i, i + 500);
    const values = chunk.map(
      (c) =>
        sql`(${tenantId}::uuid, ${c.kind}, ${c.severity}, ${c.title}, ${c.body}, ${c.entityType}, ${c.entityId}::uuid, ${c.key})`,
    );
    const { rows } = await sql<{ inserted: boolean }>`
      INSERT INTO notification (tenant_id, kind, severity, title, body, entity_type, entity_id, dedupe_key)
      VALUES ${sql.join(values)}
      ON CONFLICT (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL
      DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, severity = EXCLUDED.severity, updated_at = now()
        WHERE (notification.title, notification.body, notification.severity)
              IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.body, EXCLUDED.severity)
      RETURNING (xmax = 0) AS inserted`.execute(trx);
    opened += rows.filter((r) => r.inserted).length;
  }

  const keys = conds.map((c) => c.key);
  const { rows: resolved } = await sql<{ id: string }>`
    UPDATE notification SET resolved_at = now(), updated_at = now()
    WHERE tenant_id = ${tenantId} AND resolved_at IS NULL AND kind = ANY(${[...REMINDER_KINDS]}::text[])
      AND NOT (dedupe_key = ANY(${keys}::text[]))
    RETURNING id`.execute(trx);
  return { opened, resolved: resolved.length, open: conds.length };
}

export interface VisibleNotification {
  id: string;
  kind: string;
  severity: string;
  title: string;
  body: string | null;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
  read: boolean;
}

/**
 * Open notifications one user may see: reminder kinds allowed by their permissions (and, for the in-app list,
 * whose rule has the in-app channel), plus anything addressed to them. Most severe first, then newest.
 */
export async function visibleNotifications(
  trx: TenantTx,
  tenantId: string,
  user: { id: string; permissions: ReadonlySet<PermissionKey> },
  o: { channel: 'in_app' | 'email'; unreadOnly?: boolean; id?: string; limit?: number },
): Promise<VisibleNotification[]> {
  const rules = await loadRules(trx, tenantId);
  const kinds = visibleKinds(user.permissions).filter((k) => {
    const r = rules.find((x) => x.kind === k)!;
    return o.channel === 'in_app' ? r.inApp : r.email;
  });
  const { rows } = await sql<{
    id: string;
    kind: string;
    severity: string;
    title: string;
    body: string | null;
    entity_type: string | null;
    entity_id: string | null;
    created_at: Date;
    read: boolean;
  }>`
    SELECT n.id, n.kind, n.severity, n.title, n.body, n.entity_type, n.entity_id, n.created_at,
           (n.user_id IS NOT NULL AND n.is_read) OR EXISTS (
             SELECT 1 FROM notification_read r
             WHERE r.tenant_id = n.tenant_id AND r.notification_id = n.id AND r.user_id = ${user.id}) AS read
    FROM notification n
    WHERE n.tenant_id = ${tenantId} AND n.resolved_at IS NULL
      AND ((n.user_id IS NULL AND n.kind = ANY(${kinds}::text[])) OR n.user_id = ${user.id})
      ${o.id ? sql`AND n.id = ${o.id}` : sql``}
    ORDER BY CASE n.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, n.created_at DESC, n.id
    LIMIT ${o.limit ?? 500}`.execute(trx);
  return rows
    .filter((r) => !o.unreadOnly || !r.read)
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      severity: r.severity,
      title: r.title,
      body: r.body,
      entityType: r.entity_type,
      entityId: r.entity_id,
      createdAt: new Date(r.created_at).toISOString(),
      read: r.read,
    }));
}
