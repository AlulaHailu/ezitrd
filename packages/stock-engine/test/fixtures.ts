// Test fixtures for the stock engine: a fresh tenant on the real throwaway database, plus helpers that insert
// DRAFT documents directly (draft tables are not stock tables) and read results back through the app role.
import { randomBytes, randomUUID } from 'node:crypto';
import { sql, withTenant, type AppDb, type PlatformDb, type TenantTx } from '@ezitrd/db';
import { seedTenant, testDbs, type SeededTenant } from '@ezitrd/db/testing';
import type { EngineCtx } from '../src';

export interface Fx {
  app: AppDb;
  platform: PlatformDb;
  t: SeededTenant;
  today: string;
  days: (n: number) => string; // today + n days (negative = past)
  run: <T>(fn: (ctx: EngineCtx) => Promise<T>) => Promise<T>;
  item: (name: string) => Promise<string>;
  store: (code: string) => Promise<string>;
  customer: (name: string, creditLimit?: string) => Promise<string>;
  vendorId: string;
  customerId: string;
}

export async function makeFx(database: string, appPoolMax = 4): Promise<Fx> {
  const { app, platform } = testDbs(database, appPoolMax);
  const tag = randomBytes(3).toString('hex');
  const t = await seedTenant(platform, randomUUID(), `se-${tag}`, `Stock ${tag} PLC`);
  const run = <T>(fn: (ctx: EngineCtx) => Promise<T>) =>
    withTenant(app, t.id, (trx) => fn({ trx, tenantId: t.id, userId: t.adminUserId, ip: '127.0.0.1' }));

  const { today } = await withTenant(app, t.id, async (trx) => {
    const { rows } = await sql<{ today: string }>`SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM tenant`.execute(trx);
    return rows[0]!;
  });
  const days = (n: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const ids = await withTenant(app, t.id, async (trx) => {
    const v = await trx.selectFrom('vendor').select('id').where('tenant_id', '=', t.id).executeTakeFirstOrThrow();
    const c = await trx.selectFrom('customer').select('id').where('tenant_id', '=', t.id).executeTakeFirstOrThrow();
    return { vendorId: v.id, customerId: c.id };
  });

  let n = 0;
  return {
    app, platform, t, today, days, run, ...ids,
    item: (name) =>
      run(async ({ trx }) => {
        const base = await trx.selectFrom('item').select(['base_uom_id', 'category_id']).where('id', '=', t.itemId).executeTakeFirstOrThrow();
        const r = await trx
          .insertInto('item')
          .values({ tenant_id: t.id, sku: `T-${tag}-${++n}`, name, base_uom_id: base.base_uom_id, category_id: base.category_id })
          .returning('id')
          .executeTakeFirstOrThrow();
        return r.id;
      }),
    customer: (name, creditLimit = '0') =>
      run(async ({ trx }) => {
        const r = await trx.insertInto('customer').values({ tenant_id: t.id, name, credit_limit: creditLimit }).returning('id').executeTakeFirstOrThrow();
        return r.id;
      }),
    store: (code) =>
      run(async ({ trx }) => {
        const r = await trx.insertInto('store').values({ tenant_id: t.id, code, name: `Store ${code}` }).returning('id').executeTakeFirstOrThrow();
        return r.id;
      }),
  };
}

// ---------------------------------------------------------------------------
// Draft documents
// ---------------------------------------------------------------------------
export interface PurchaseDraft {
  storeId: string;
  date: string;
  currency?: string;
  rate?: string;
  orderId?: string;
  lines: { itemId: string; qty: string; price: string; orderLineId?: string }[];
  costs?: { amount: string; method?: 'by_value' | 'by_qty' | 'manual'; toVendor?: boolean; kind?: 'freight' | 'customs' | 'clearing' | 'other'; manual?: string[] }[];
}

export async function draftPurchase(fx: Fx, trx: TenantTx, d: PurchaseDraft): Promise<{ id: string; lineIds: string[] }> {
  const p = await trx
    .insertInto('purchase')
    .values({
      tenant_id: fx.t.id, vendor_id: fx.vendorId, store_id: d.storeId, purchase_date: d.date,
      currency: d.currency ?? 'ETB', exchange_rate: d.rate ?? '1', order_id: d.orderId ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const lineIds: string[] = [];
  for (const [i, l] of d.lines.entries()) {
    const r = await trx
      .insertInto('purchase_line')
      .values({
        tenant_id: fx.t.id, purchase_id: p.id, item_id: l.itemId, qty: l.qty, unit_price: l.price,
        unit_price_base: '0', line_total_base: '0', line_no: i + 1, order_line_id: l.orderLineId ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    lineIds.push(r.id);
  }
  for (const c of d.costs ?? []) {
    const ac = await trx
      .insertInto('purchase_additional_cost')
      .values({
        tenant_id: fx.t.id, purchase_id: p.id, kind: c.kind ?? 'freight', amount_base: c.amount,
        allocation_method: c.method ?? 'by_value', payable_to_vendor: c.toVendor ?? false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const [i, amt] of (c.manual ?? []).entries()) {
      await trx
        .insertInto('purchase_additional_cost_line')
        .values({ tenant_id: fx.t.id, additional_cost_id: ac.id, purchase_line_id: lineIds[i]!, amount_base: amt })
        .execute();
    }
  }
  return { id: p.id, lineIds };
}

export interface SaleDraft {
  storeId: string;
  date: string;
  customerId?: string;
  paymentType?: 'cash' | 'credit';
  dueDate?: string;
  lines: { itemId: string; qty: string; price: string; discountPct?: string; taxRateId?: string }[];
}

export async function draftSale(fx: Fx, trx: TenantTx, d: SaleDraft): Promise<string> {
  const s = await trx
    .insertInto('sale')
    .values({
      tenant_id: fx.t.id, customer_id: d.customerId ?? fx.customerId, store_id: d.storeId, sale_date: d.date,
      payment_type: d.paymentType ?? 'cash', due_date: d.dueDate ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const [i, l] of d.lines.entries()) {
    await trx
      .insertInto('sale_line')
      .values({
        tenant_id: fx.t.id, sale_id: s.id, item_id: l.itemId, qty: l.qty, unit_price: l.price,
        discount_pct: l.discountPct ?? '0', line_total: '0', line_no: i + 1, tax_rate_id: l.taxRateId ?? null,
      })
      .execute();
  }
  return s.id;
}

/** Draft sales return against a posted sale. Lines name the sale line by its position (0-based) on the sale. */
export async function draftSalesReturn(
  fx: Fx,
  trx: TenantTx,
  d: { saleId: string; storeId: string; date: string; lines: { saleLine: number; qty: string; restock?: boolean }[] },
): Promise<string> {
  const sale = await trx.selectFrom('sale').select('customer_id').where('id', '=', d.saleId).executeTakeFirstOrThrow();
  const saleLines = await trx
    .selectFrom('sale_line').select(['id', 'item_id', 'unit_price'])
    .where('sale_id', '=', d.saleId).orderBy('line_no').orderBy('id').execute();
  const r = await trx
    .insertInto('sales_return')
    .values({ tenant_id: fx.t.id, sale_id: d.saleId, customer_id: sale.customer_id, store_id: d.storeId, return_date: d.date })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const [i, l] of d.lines.entries()) {
    const sl = saleLines[l.saleLine]!;
    await trx
      .insertInto('sales_return_line')
      .values({
        tenant_id: fx.t.id, return_id: r.id, sale_line_id: sl.id, item_id: sl.item_id, qty: l.qty,
        unit_price: sl.unit_price, restock: l.restock ?? true, line_no: i + 1,
      })
      .execute();
  }
  return r.id;
}

export async function draftTransfer(
  fx: Fx,
  trx: TenantTx,
  d: { from: string; to: string; date: string; extraCost?: string; lines: { itemId: string; qty: string }[] },
): Promise<string> {
  const { rows } = await sql<{ n: string }>`SELECT next_doc_number('TRF') AS n`.execute(trx);
  const t = await trx
    .insertInto('transfer')
    .values({
      tenant_id: fx.t.id, number: rows[0]!.n, from_store_id: d.from, to_store_id: d.to, transfer_date: d.date,
      extra_cost: d.extraCost ?? '0',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const [i, l] of d.lines.entries()) {
    await trx.insertInto('transfer_line').values({ tenant_id: fx.t.id, transfer_id: t.id, item_id: l.itemId, qty: l.qty, line_no: i + 1 }).execute();
  }
  return t.id;
}

export async function draftAdjustment(
  fx: Fx,
  trx: TenantTx,
  d: {
    storeId: string;
    date: string;
    reason: 'count' | 'damage' | 'loss' | 'expiry' | 'opening' | 'other';
    lines: { itemId: string; qtyDelta: string; unitCost?: string; batchId?: string }[];
  },
): Promise<string> {
  const a = await trx
    .insertInto('stock_adjustment')
    .values({ tenant_id: fx.t.id, store_id: d.storeId, adjustment_date: d.date, reason: d.reason })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const [i, l] of d.lines.entries()) {
    await trx
      .insertInto('adjustment_line')
      .values({
        tenant_id: fx.t.id, adjustment_id: a.id, item_id: l.itemId, qty_delta: l.qtyDelta,
        unit_cost: l.unitCost ?? null, batch_id: l.batchId ?? null, line_no: i + 1,
      })
      .execute();
  }
  return a.id;
}

export async function draftPurchaseReturn(
  fx: Fx,
  trx: TenantTx,
  d: { storeId: string; date: string; purchaseId?: string; lines: { itemId: string; batchId: string; qty: string; purchaseLineId?: string; credit?: string }[] },
): Promise<string> {
  const r = await trx
    .insertInto('purchase_return')
    .values({ tenant_id: fx.t.id, vendor_id: fx.vendorId, store_id: d.storeId, return_date: d.date, purchase_id: d.purchaseId ?? null })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const [i, l] of d.lines.entries()) {
    await trx
      .insertInto('purchase_return_line')
      .values({
        tenant_id: fx.t.id, return_id: r.id, item_id: l.itemId, batch_id: l.batchId, qty: l.qty, unit_cost: '0',
        purchase_line_id: l.purchaseLineId ?? null, credit_amount: l.credit ?? null, line_no: i + 1,
      })
      .execute();
  }
  return r.id;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
export async function onHand(fx: Fx, storeId: string, itemId: string): Promise<string> {
  return fx.run(async ({ trx }) => {
    const { rows } = await sql<{ q: string | null }>`
      SELECT sum(qty_on_hand)::numeric(18,3)::text AS q FROM stock_balance WHERE store_id = ${storeId} AND item_id = ${itemId}`.execute(trx);
    return rows[0]?.q ?? '0.000';
  });
}

/** Σ qty_on_hand × unit_cost (2 dp per batch) for the tenant, optionally one store. */
export async function valuation(fx: Fx, storeId?: string): Promise<string> {
  return fx.run(async ({ trx }) => {
    const { rows } = await sql<{ v: string | null }>`
      SELECT coalesce(sum(round(sb.qty_on_hand * b.unit_cost, 2)), 0)::numeric(18,2)::text AS v
      FROM stock_balance sb JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
      WHERE (${storeId ?? null}::uuid IS NULL OR sb.store_id = ${storeId ?? null}::uuid)`.execute(trx);
    return rows[0]!.v!;
  });
}

export async function batchById(fx: Fx, id: string) {
  return fx.run(({ trx }) => trx.selectFrom('batch').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
}

export async function balanceOf(fx: Fx, batchId: string): Promise<string> {
  return fx.run(async ({ trx }) => {
    const r = await trx.selectFrom('stock_balance').select('qty_on_hand').where('batch_id', '=', batchId).executeTakeFirst();
    return r?.qty_on_hand ?? '0.000';
  });
}

export async function mismatches(fx: Fx): Promise<unknown[]> {
  return fx.run(async ({ trx }) => (await sql`SELECT * FROM v_stock_balance_mismatch`.execute(trx)).rows);
}

/** Counts used to prove "nothing was written". */
export async function footprint(fx: Fx) {
  return fx.run(async ({ trx }) => {
    const { rows } = await sql<Record<string, string>>`
      SELECT (SELECT count(*) FROM stock_movement)::text AS movements,
             (SELECT count(*) FROM batch)::text AS batches,
             (SELECT count(*) FROM sale_line_batch)::text AS slb,
             (SELECT count(*) FROM transfer_line_batch)::text AS tlb,
             (SELECT coalesce(sum(qty_on_hand), 0)::text FROM stock_balance) AS on_hand,
             (SELECT string_agg(doc_type || ':' || next_value, ',' ORDER BY doc_type) FROM document_sequence) AS seqs,
             (SELECT count(*) FROM audit_log)::text AS audits`.execute(trx);
    return rows[0]!;
  });
}
