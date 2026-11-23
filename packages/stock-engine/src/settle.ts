// Document money (D-111, D-112): what a sale / purchase has been paid and credited, always RECOMPUTED from its
// sources (allocations of posted payments; applied credit of posted returns), never adjusted by +/-.
//   outstanding    = total - paid_total - credited_total   (total = sale.grand_total / purchase.vendor_payable_total)
//   payment_status = paid when outstanding = 0 and total > 0; partial when anything was paid or credited; else unpaid
import { sql } from '@ezitrd/db';
import { D, dec, money, type Dec } from '@ezitrd/shared';
import { notFound } from './errors';
import type { EngineCtx } from './ledger';

export type MoneyDoc = 'sale' | 'purchase';

export interface DocMoney {
  id: string;
  partyId: string;
  status: string;
  total: Dec;
  paid: Dec;
  credited: Dec;
  outstanding: Dec;
}

/** Locks the document row (FOR UPDATE) and returns its money state. */
export async function lockDocMoney(ctx: EngineCtx, doc: MoneyDoc, id: string): Promise<DocMoney> {
  const { rows } =
    doc === 'sale'
      ? await sql<{ id: string; party_id: string; status: string; total: string; paid: string; credited: string }>`
          SELECT id, customer_id AS party_id, status, grand_total AS total, paid_total AS paid, credited_total AS credited
          FROM sale WHERE tenant_id = ${ctx.tenantId} AND id = ${id} FOR UPDATE`.execute(ctx.trx)
      : await sql<{ id: string; party_id: string; status: string; total: string; paid: string; credited: string }>`
          SELECT id, vendor_id AS party_id, status, vendor_payable_total AS total, paid_total AS paid, credited_total AS credited
          FROM purchase WHERE tenant_id = ${ctx.tenantId} AND id = ${id} FOR UPDATE`.execute(ctx.trx);
  const r = rows[0];
  if (!r) throw notFound(doc, id);
  const total = dec(r.total);
  const paid = dec(r.paid);
  const credited = dec(r.credited);
  return { id: r.id, partyId: r.party_id, status: r.status, total, paid, credited, outstanding: total.minus(paid).minus(credited) };
}

export function paymentStatus(total: Dec, paid: Dec, credited: Dec): 'unpaid' | 'partial' | 'paid' {
  const settled = paid.plus(credited);
  if (total.greaterThan(0) && settled.greaterThanOrEqualTo(total)) return 'paid';
  return settled.greaterThan(0) ? 'partial' : 'unpaid';
}

/** Recompute paid_total, credited_total and payment_status of one posted sale or purchase from their sources. */
export async function refreshDocMoney(ctx: EngineCtx, doc: MoneyDoc, id: string): Promise<{ paid: string; credited: string; status: string }> {
  const col = doc === 'sale' ? sql.ref('pa.sale_id') : sql.ref('pa.purchase_id');
  const { rows: pr } = await sql<{ paid: string }>`
    SELECT coalesce(sum(pa.amount), 0)::text AS paid FROM payment_allocation pa
    JOIN payment p ON p.tenant_id = pa.tenant_id AND p.id = pa.payment_id
    WHERE pa.tenant_id = ${ctx.tenantId} AND ${col} = ${id} AND p.status = 'posted'`.execute(ctx.trx);
  const { rows: cr } =
    doc === 'sale'
      ? await sql<{ credited: string }>`
          SELECT coalesce(sum(applied_total), 0)::text AS credited FROM sales_return
          WHERE tenant_id = ${ctx.tenantId} AND sale_id = ${id} AND status = 'posted'`.execute(ctx.trx)
      : await sql<{ credited: string }>`
          SELECT coalesce(sum(applied_total), 0)::text AS credited FROM purchase_return
          WHERE tenant_id = ${ctx.tenantId} AND purchase_id = ${id} AND status = 'posted'`.execute(ctx.trx);
  const paid = dec(pr[0]!.paid);
  const credited = dec(cr[0]!.credited);
  const table = doc === 'sale' ? 'sale' : 'purchase';
  const totalCol = doc === 'sale' ? 'grand_total' : 'vendor_payable_total';
  const { rows } = await sql<{ total: string }>`
    SELECT ${sql.ref(totalCol)}::text AS total FROM ${sql.table(table)} WHERE tenant_id = ${ctx.tenantId} AND id = ${id}`.execute(ctx.trx);
  const status = paymentStatus(dec(rows[0]!.total), paid, credited);
  await sql`
    UPDATE ${sql.table(table)} SET paid_total = ${money(paid)}, credited_total = ${money(credited)}, payment_status = ${status}
    WHERE tenant_id = ${ctx.tenantId} AND id = ${id}`.execute(ctx.trx);
  return { paid: money(paid), credited: money(credited), status };
}

export const ZERO = new D(0) as Dec;
