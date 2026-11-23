// The ONLY code that writes batch, stock_movement and stock_balance (CLAUDE.md "Stock").
// Every function here runs inside the caller's withTenant transaction; nothing commits on its own.
import { sql, type TenantTx } from '@ezitrd/db';
import { dec, qty, type Dec } from '@ezitrd/shared';
import { insufficient, StockError } from './errors';
import type { FifoRow } from './fifo';

export interface EngineCtx {
  trx: TenantTx;
  tenantId: string; // from the verified session, same as the one passed to withTenant
  userId: string | null; // actor for audit and created_by
  ip?: string | null;
}

export type MovementType =
  | 'purchase_in'
  | 'sale_out'
  | 'transfer_out'
  | 'transfer_in'
  | 'sales_return_in'
  | 'purchase_return_out'
  | 'adjustment_in'
  | 'adjustment_out'
  | 'opening';

export type DocType = 'purchase' | 'sale' | 'transfer' | 'adjustment' | 'purchase_return' | 'sales_return';

// ---------------------------------------------------------------------------
// Dates (D-36, D-92). Business dates are 'YYYY-MM-DD' strings, compared in SQL in the tenant's time zone.
// ---------------------------------------------------------------------------
export async function checkPostingDate(ctx: EngineCtx, date: string): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new StockError('VALIDATION', 'Invalid date', { date });
  const { rows } = await sql<{ today: string; locked: boolean; too_old: boolean; future: boolean }>`
    SELECT (now() AT TIME ZONE t.timezone)::date::text AS today,
           (t.period_locked_until IS NOT NULL AND ${date}::date <= t.period_locked_until) AS locked,
           (${date}::date < (now() AT TIME ZONE t.timezone)::date - t.backdate_window_days) AS too_old,
           (${date}::date > (now() AT TIME ZONE t.timezone)::date) AS future
    FROM tenant t WHERE t.id = ${ctx.tenantId}`.execute(ctx.trx);
  const r = rows[0];
  if (!r) throw new StockError('NOT_FOUND', 'tenant not found');
  const reason = r.locked ? 'period_locked' : r.too_old ? 'before_backdate_window' : r.future ? 'future_date' : null;
  if (reason) throw new StockError('DATE_NOT_ALLOWED', 'This date is not allowed for posting', { date, reason, today: r.today });
}

/** Tenant-local today, for operations dated "now" (cancellations). */
export async function tenantToday(ctx: EngineCtx): Promise<string> {
  const { rows } = await sql<{ today: string }>`
    SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM tenant WHERE id = ${ctx.tenantId}`.execute(ctx.trx);
  return rows[0]!.today;
}

/** Gapless per-tenant number. Rolled back with the transaction, so a failed posting consumes no number. */
export async function nextNumber(ctx: EngineCtx, docType: string): Promise<string> {
  const { rows } = await sql<{ n: string }>`SELECT next_doc_number(${docType}) AS n`.execute(ctx.trx);
  return rows[0]!.n;
}

// ---------------------------------------------------------------------------
// Batches
// ---------------------------------------------------------------------------
export interface NewBatch {
  itemId: string;
  storeId: string;
  sourceType: 'purchase' | 'transfer' | 'sales_return' | 'adjustment' | 'opening';
  sourceId: string;
  parentBatchId?: string | null;
  receivedDate: string;
  qtyReceived: string;
  unitCost: string;
}

export async function createBatch(ctx: EngineCtx, b: NewBatch): Promise<{ id: string; batchNo: string }> {
  const batchNo = b.parentBatchId ? await childBatchNo(ctx, b.parentBatchId) : await nextNumber(ctx, 'BAT');
  const row = await ctx.trx
    .insertInto('batch')
    .values({
      tenant_id: ctx.tenantId,
      batch_no: batchNo,
      item_id: b.itemId,
      store_id: b.storeId,
      source_type: b.sourceType,
      source_id: b.sourceId,
      parent_batch_id: b.parentBatchId ?? null,
      received_date: b.receivedDate,
      qty_received: b.qtyReceived,
      unit_cost: b.unitCost,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: row.id, batchNo };
}

/** Child batch number: parent_batch_no + '-' + n (B-0104-1, B-0104-2, ...). */
async function childBatchNo(ctx: EngineCtx, parentId: string): Promise<string> {
  // Serialise child numbering per parent, so two concurrent receipts cannot pick the same n.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`batch-child:${ctx.tenantId}:${parentId}`}, 0))`.execute(ctx.trx);
  const parent = await ctx.trx
    .selectFrom('batch')
    .select('batch_no')
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', parentId)
    .executeTakeFirst();
  if (!parent) throw new StockError('NOT_FOUND', 'batch not found', { id: parentId });
  const { n } = await ctx.trx
    .selectFrom('batch')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('tenant_id', '=', ctx.tenantId)
    .where('parent_batch_id', '=', parentId)
    .executeTakeFirstOrThrow();
  return `${parent.batch_no}-${Number(n) + 1}`;
}

// ---------------------------------------------------------------------------
// Movements + balances
// ---------------------------------------------------------------------------
export interface Movement {
  type: MovementType;
  date: string;
  itemId: string;
  storeId: string;
  batchId: string;
  qtyDelta: Dec; // + in, - out
  unitCost: string;
  docType: DocType;
  docId: string;
  docLineId?: string | null;
  reversesMovementId?: string | null;
}

/**
 * Appends one ledger row and applies it to stock_balance. For decreases the caller must already hold the
 * balance row lock (lockFifo / lockBatch). The CHECK (qty_on_hand >= 0) is the last line of defence.
 */
export async function applyMovement(ctx: EngineCtx, m: Movement): Promise<string> {
  if (m.qtyDelta.isZero()) throw new Error('applyMovement: zero quantity');
  const delta = qty(m.qtyDelta);
  const row = await ctx.trx
    .insertInto('stock_movement')
    .values({
      tenant_id: ctx.tenantId,
      movement_date: m.date,
      movement_type: m.type,
      item_id: m.itemId,
      store_id: m.storeId,
      batch_id: m.batchId,
      qty_delta: delta,
      unit_cost: m.unitCost,
      doc_type: m.docType,
      doc_id: m.docId,
      doc_line_id: m.docLineId ?? null,
      reverses_movement_id: m.reversesMovementId ?? null,
      created_by: ctx.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  if (m.qtyDelta.greaterThan(0)) {
    await sql`
      INSERT INTO stock_balance (tenant_id, store_id, batch_id, item_id, qty_on_hand)
      VALUES (${ctx.tenantId}, ${m.storeId}, ${m.batchId}, ${m.itemId}, ${delta})
      ON CONFLICT (tenant_id, store_id, batch_id)
      DO UPDATE SET qty_on_hand = stock_balance.qty_on_hand + EXCLUDED.qty_on_hand, updated_at = now()`.execute(ctx.trx);
  } else {
    const res = await ctx.trx
      .updateTable('stock_balance')
      .set({ qty_on_hand: sql`qty_on_hand + ${delta}::numeric`, updated_at: sql`now()` })
      .where('tenant_id', '=', ctx.tenantId)
      .where('store_id', '=', m.storeId)
      .where('batch_id', '=', m.batchId)
      .where('qty_on_hand', '>=', qty(m.qtyDelta.negated()))
      .executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) {
      throw insufficient(m.itemId, m.storeId, qty(m.qtyDelta.negated()), 'unknown');
    }
  }
  return row.id;
}

/**
 * Locks every balance row of one item in one store with stock, in FIFO order (docs/04 postSale step 3).
 * Callers process items in ascending item_id order, so two transactions always lock in the same order.
 */
export async function lockFifo(ctx: EngineCtx, storeId: string, itemId: string): Promise<FifoRow[]> {
  const { rows } = await sql<{ batch_id: string; qty_on_hand: string; unit_cost: string }>`
    SELECT sb.batch_id, sb.qty_on_hand, b.unit_cost
    FROM stock_balance sb
    JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
    WHERE sb.tenant_id = ${ctx.tenantId} AND sb.store_id = ${storeId} AND sb.item_id = ${itemId} AND sb.qty_on_hand > 0
    ORDER BY b.received_date, b.created_at, b.id
    FOR UPDATE OF sb`.execute(ctx.trx);
  return rows.map((r) => ({ batchId: r.batch_id, qtyOnHand: r.qty_on_hand, unitCost: r.unit_cost }));
}

/** Sum of qty in a set of FIFO rows. */
export function totalOnHand(rows: FifoRow[]): Dec {
  return rows.reduce((s, r) => s.plus(r.qtyOnHand), dec('0'));
}

/** Sorted unique item ids: the fixed lock order across items. */
export function itemOrder(itemIds: string[]): string[] {
  return [...new Set(itemIds)].sort();
}

// ---------------------------------------------------------------------------
// Audit (same transaction as the change)
// ---------------------------------------------------------------------------
export async function audit(
  ctx: EngineCtx,
  action: string,
  entityType: string,
  entityId: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): Promise<void> {
  await ctx.trx
    .insertInto('audit_log')
    .values({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      before_data: before ? JSON.stringify(before) : null,
      after_data: after ? JSON.stringify(after) : null,
      ip: ctx.ip ?? null,
    })
    .execute();
}

// ---------------------------------------------------------------------------
// Retry on serialization failure / deadlock (docs/04 "Concurrency"). Wrap the WHOLE withTenant call:
//   await withStockRetry(() => withTenant(db, tenantId, (trx) => postSale({ trx, ... }, id)))
// ---------------------------------------------------------------------------
const RETRY_CODES = new Set(['40001', '40P01']);

export async function withStockRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      if (attempt >= retries || typeof code !== 'string' || !RETRY_CODES.has(code)) throw e;
      await new Promise((r) => setTimeout(r, 20 * (attempt + 1) + Math.floor(Math.random() * 30)));
    }
  }
}
