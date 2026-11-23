// postSalesReturn (docs/04, T8; D-113, D-114). A sales return is a credit note against ONE posted sale.
// Each line names a sale line; returned qty is matched against the batches that sale line consumed,
// LAST-CONSUMED FIRST (newest FIFO slice first), skipping what earlier returns of that line already matched.
//   restock = true  -> child batch in the return store at the ORIGINAL slice cost, keeping the source batch's
//                      received_date (D-34); movement sales_return_in.
//   restock = false -> damaged: no stock movement, the cost stays in COGS; the customer is still credited.
// Credit = qty x the sale line's price less its discount, plus tax at the rate copied on the sale.
// The credit first settles what the sale still owes (credited_total); the rest stays on account.
// Posted returns are not cancelled (credit notes are corrected by a new document, e-invoice rule).
import { sql } from '@ezitrd/db';
import { D, dec, money, qty as fmtQty, round2, type Dec } from '@ezitrd/shared';
import { invalidState, notFound, validation } from './errors';
import { applyMovement, audit, checkPostingDate, createBatch, nextNumber, type EngineCtx } from './ledger';
import { lockDocMoney, refreshDocMoney } from './settle';
import { computeTax, writeTaxLines } from './tax';

export interface PostedSalesReturn {
  id: string;
  number: string;
  subtotal: string;
  taxTotal: string;
  creditTotal: string;
  appliedTotal: string; // part of the credit that settled the sale; the rest is on account
  lines: {
    id: string;
    lineTotal: string;
    taxAmount: string;
    slices: { sourceBatchId: string; newBatchId: string | null; qty: string; unitCost: string }[];
  }[];
}

export async function postSalesReturn(ctx: EngineCtx, returnId: string): Promise<PostedSalesReturn> {
  const { trx, tenantId } = ctx;
  const r = await trx
    .selectFrom('sales_return')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', returnId)
    .forUpdate()
    .executeTakeFirst();
  if (!r) throw notFound('sales return', returnId);
  if (r.status !== 'draft') throw invalidState('sales return', r.status, 'draft');
  if (!r.sale_id) throw validation('A sales return must point at the sale it returns');
  await checkPostingDate(ctx, r.return_date);

  // Lock the sale: serialises returns of the same sale (no over-return) and its money.
  const sale = await lockDocMoney(ctx, 'sale', r.sale_id);
  if (sale.status !== 'posted') throw validation('Only a posted sale can be returned');
  if (sale.partyId !== r.customer_id) throw validation('Return customer differs from the sale customer');
  const saleRow = await trx.selectFrom('sale').select('sale_date').where('tenant_id', '=', tenantId).where('id', '=', r.sale_id).executeTakeFirstOrThrow();
  if (r.return_date < saleRow.sale_date) throw validation('The return date cannot be before the sale date');

  const lines = await trx
    .selectFrom('sales_return_line as l')
    .leftJoin('sale_line as sl', (j) => j.onRef('sl.tenant_id', '=', 'l.tenant_id').onRef('sl.id', '=', 'l.sale_line_id'))
    .select([
      'l.id', 'l.item_id', 'l.qty', 'l.restock', 'l.sale_line_id',
      'sl.sale_id as sl_sale_id', 'sl.item_id as sl_item_id', 'sl.qty as sl_qty', 'sl.unit_price as sl_price',
      'sl.discount_pct as sl_discount', 'sl.tax_rate_id as sl_tax_rate_id',
    ])
    .where('l.tenant_id', '=', tenantId)
    .where('l.return_id', '=', returnId)
    .orderBy('l.line_no')
    .orderBy('l.id')
    .execute();
  if (lines.length === 0) throw validation('A sales return needs at least one line');

  // Quantity check per sale line: earlier posted returns + this return <= sold.
  const wanted = new Map<string, Dec>();
  for (const l of lines) {
    if (!l.sale_line_id || l.sl_sale_id !== r.sale_id) throw validation('Each line must name a line of the returned sale', { lineId: l.id });
    if (l.sl_item_id !== l.item_id) throw validation('Line item differs from the sale line item', { lineId: l.id });
    wanted.set(l.sale_line_id, (wanted.get(l.sale_line_id) ?? new D(0)).plus(l.qty));
  }
  const already = await returnedSoFar(ctx, [...wanted.keys()]);
  for (const [saleLineId, w] of wanted) {
    const sold = dec(lines.find((l) => l.sale_line_id === saleLineId)!.sl_qty!);
    const before = already.get(saleLineId) ?? new D(0);
    if (before.plus(w).greaterThan(sold)) {
      throw validation('More than was sold on that line', {
        saleLineId,
        sold: fmtQty(sold),
        alreadyReturned: fmtQty(before),
        requested: fmtQty(w),
      });
    }
  }

  // Rates copied on the sale (history-safe), for the tax on the credit.
  const { rows: saleRates } = await sql<{ tax_rate_id: string; rate_pct: string }>`
    SELECT tax_rate_id, rate_pct::text FROM document_tax_line
    WHERE tenant_id = ${tenantId} AND doc_type = 'sale' AND doc_id = ${r.sale_id} AND tax_rate_id IS NOT NULL`.execute(trx);
  const ratePct = new Map(saleRates.map((x) => [x.tax_rate_id, x.rate_pct]));

  const nets = new Map<string, Dec>();
  for (const l of lines) {
    nets.set(l.id, round2(dec(l.qty).times(l.sl_price!).times(new D(100).minus(l.sl_discount!)).dividedBy(100)));
  }
  const tax = await computeTax(
    ctx,
    lines.map((l) => ({ key: l.id, net: nets.get(l.id)!, taxRateId: l.sl_tax_rate_id && ratePct.has(l.sl_tax_rate_id) ? l.sl_tax_rate_id : null })),
    ratePct,
  );

  // Match and restock. `skip` tracks what earlier returns (and earlier lines of this one) already matched.
  const skip = new Map(already);
  const out: PostedSalesReturn['lines'] = [];
  let subtotal = new D(0) as Dec;
  for (const l of lines) {
    const slices = await trx
      .selectFrom('sale_line_batch as slb')
      .innerJoin('batch as b', (j) => j.onRef('b.tenant_id', '=', 'slb.tenant_id').onRef('b.id', '=', 'slb.batch_id'))
      .select(['slb.batch_id', 'slb.qty', 'slb.unit_cost', 'b.received_date'])
      .where('slb.tenant_id', '=', tenantId)
      .where('slb.sale_line_id', '=', l.sale_line_id!)
      .orderBy('b.received_date', 'desc')
      .orderBy('b.created_at', 'desc')
      .orderBy('b.id', 'desc')
      .execute();
    let toSkip = skip.get(l.sale_line_id!) ?? new D(0);
    let left = dec(l.qty);
    const matched: PostedSalesReturn['lines'][number]['slices'] = [];
    for (const sl of slices) {
      if (left.isZero()) break;
      let avail = dec(sl.qty);
      const skipped = D.min(avail, toSkip);
      avail = avail.minus(skipped);
      toSkip = toSkip.minus(skipped);
      if (avail.isZero()) continue;
      const take = D.min(avail, left);
      left = left.minus(take);
      let newBatchId: string | null = null;
      if (l.restock) {
        const nb = await createBatch(ctx, {
          itemId: l.item_id,
          storeId: r.store_id,
          sourceType: 'sales_return',
          sourceId: r.id,
          parentBatchId: sl.batch_id,
          receivedDate: sl.received_date,
          qtyReceived: fmtQty(take),
          unitCost: sl.unit_cost,
        });
        newBatchId = nb.id;
        await applyMovement(ctx, {
          type: 'sales_return_in',
          date: r.return_date,
          itemId: l.item_id,
          storeId: r.store_id,
          batchId: nb.id,
          qtyDelta: take,
          unitCost: sl.unit_cost,
          docType: 'sales_return',
          docId: r.id,
          docLineId: l.id,
        });
      }
      await trx
        .insertInto('sales_return_line_batch')
        .values({ tenant_id: tenantId, return_line_id: l.id, source_batch_id: sl.batch_id, new_batch_id: newBatchId, qty: fmtQty(take), unit_cost: sl.unit_cost })
        .execute();
      matched.push({ sourceBatchId: sl.batch_id, newBatchId, qty: fmtQty(take), unitCost: sl.unit_cost });
    }
    if (!left.isZero()) throw new Error('postSalesReturn: sale slices do not cover the sold quantity'); // I4 broken
    skip.set(l.sale_line_id!, (skip.get(l.sale_line_id!) ?? new D(0)).plus(l.qty));

    const lineTax = tax.perLine.get(l.id)!;
    await trx
      .updateTable('sales_return_line')
      .set({
        unit_price: l.sl_price!,
        discount_pct: l.sl_discount!,
        line_total: money(nets.get(l.id)!),
        tax_rate_id: tax.enabled && l.sl_tax_rate_id && ratePct.has(l.sl_tax_rate_id) ? l.sl_tax_rate_id : null,
        tax_amount: money(lineTax),
        new_batch_id: matched.length === 1 ? matched[0]!.newBatchId : null,
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', l.id)
      .execute();
    subtotal = subtotal.plus(nets.get(l.id)!);
    out.push({ id: l.id, lineTotal: money(nets.get(l.id)!), taxAmount: money(lineTax), slices: matched });
  }

  const credit = subtotal.plus(tax.total);
  const applied = D.max(0, D.min(credit, sale.outstanding));
  const number = await nextNumber(ctx, 'SRT');
  await trx
    .updateTable('sales_return')
    .set({ number, status: 'posted', subtotal: money(subtotal), tax_total: money(tax.total), credit_total: money(credit), applied_total: money(applied) })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', r.id)
    .execute();
  await writeTaxLines(ctx, 'sales_return', r.id, tax.groups);
  await refreshDocMoney(ctx, 'sale', r.sale_id);

  const result: PostedSalesReturn = {
    id: r.id,
    number,
    subtotal: money(subtotal),
    taxTotal: money(tax.total),
    creditTotal: money(credit),
    appliedTotal: money(applied),
    lines: out,
  };
  await audit(ctx, 'sales_return.post', 'sales_return', r.id, { status: 'draft' }, {
    number,
    saleId: r.sale_id,
    creditTotal: result.creditTotal,
    appliedTotal: result.appliedTotal,
  });
  return result;
}

/** Quantity already returned per sale line by POSTED returns (restocked or not). */
async function returnedSoFar(ctx: EngineCtx, saleLineIds: string[]): Promise<Map<string, Dec>> {
  if (saleLineIds.length === 0) return new Map();
  const rows = await ctx.trx
    .selectFrom('sales_return_line as l')
    .innerJoin('sales_return as r', (j) => j.onRef('r.tenant_id', '=', 'l.tenant_id').onRef('r.id', '=', 'l.return_id'))
    .select(['l.sale_line_id', (eb) => eb.fn.sum<string>('l.qty').as('q')])
    .where('l.tenant_id', '=', ctx.tenantId)
    .where('l.sale_line_id', 'in', saleLineIds)
    .where('r.status', '=', 'posted')
    .groupBy('l.sale_line_id')
    .execute();
  return new Map(rows.map((x) => [x.sale_line_id!, dec(String(x.q))]));
}
