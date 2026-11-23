// postPurchase (docs/04): goods receipt with landed cost, foreign currency, PO progress, tax lines (when on),
// optional payment.
import { sql } from '@ezitrd/db';
import { allocate, D, dec, money, qty, round2, round4, unitCost, type Dec } from '@ezitrd/shared';
import { invalidState, notFound, validation } from './errors';
import { applyMovement, audit, checkPostingDate, createBatch, nextNumber, type EngineCtx } from './ledger';
import { payDocumentNow } from './payment';
import { paymentStatus as paidStatus } from './settle';
import { computeTax, writeTaxLines } from './tax';

export interface PurchasePaymentInput {
  amount: string; // ETB, > 0, <= vendor payable
  method: 'cash' | 'bank_transfer' | 'mobile_money' | 'cheque' | 'other';
  reference?: string | null;
}

export interface PostedPurchase {
  id: string;
  number: string;
  goodsTotal: string;
  additionalCostTotal: string;
  vendorPayableTotal: string;
  taxTotal: string;
  paidTotal: string;
  paymentStatus: 'unpaid' | 'partial' | 'paid';
  lines: { id: string; batchId: string; batchNo: string; landedUnitCost: string; allocatedAdditionalCost: string }[];
}

export async function postPurchase(
  ctx: EngineCtx,
  purchaseId: string,
  opts: { payment?: PurchasePaymentInput } = {},
): Promise<PostedPurchase> {
  const { trx, tenantId } = ctx;
  const p = await trx
    .selectFrom('purchase')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', purchaseId)
    .forUpdate()
    .executeTakeFirst();
  if (!p) throw notFound('purchase', purchaseId);
  if (p.status !== 'draft') throw invalidState('purchase', p.status, 'draft');
  await checkPostingDate(ctx, p.purchase_date);

  const lines = await trx
    .selectFrom('purchase_line')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('purchase_id', '=', purchaseId)
    .orderBy('line_no')
    .orderBy('id')
    .execute();
  if (lines.length === 0) throw validation('A purchase needs at least one line');

  // Step 2: base-currency values.
  const rate = dec(p.exchange_rate);
  const calc = lines.map((l) => ({
    line: l,
    unitPriceBase: round4(dec(l.unit_price).times(rate)),
    lineTotalBase: round2(dec(l.qty).times(l.unit_price).times(rate)),
    extra: new D(0) as Dec,
  }));

  // Step 3: allocate each additional cost across lines (largest remainder; sums exactly).
  const costs = await trx
    .selectFrom('purchase_additional_cost')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('purchase_id', '=', purchaseId)
    .orderBy('id')
    .execute();
  for (const c of costs) {
    if (dec(c.amount_base).isZero()) continue;
    let weights: string[];
    if (c.allocation_method === 'by_value') {
      weights = calc.map((x) => x.lineTotalBase.toFixed(2));
      if (weights.every((w) => dec(w).isZero())) weights = calc.map((x) => x.line.qty); // all free goods: fall back
    } else if (c.allocation_method === 'by_qty') {
      weights = calc.map((x) => x.line.qty);
    } else {
      const manual = await trx
        .selectFrom('purchase_additional_cost_line')
        .select(['purchase_line_id', 'amount_base'])
        .where('tenant_id', '=', tenantId)
        .where('additional_cost_id', '=', c.id)
        .execute();
      const byLine = new Map(manual.map((m) => [m.purchase_line_id, m.amount_base]));
      if (manual.some((m) => !calc.some((x) => x.line.id === m.purchase_line_id))) {
        throw validation('Manual cost split refers to a line of another purchase', { additionalCostId: c.id });
      }
      weights = calc.map((x) => byLine.get(x.line.id) ?? '0');
      const sum = weights.reduce((s, w) => s.plus(w), new D(0));
      if (!sum.equals(dec(c.amount_base))) {
        throw validation('Manual cost split must add up to the cost amount', {
          additionalCostId: c.id,
          amount: money(c.amount_base),
          split: money(sum),
        });
      }
    }
    const parts = allocate(money(c.amount_base), weights);
    parts.forEach((part, i) => (calc[i]!.extra = calc[i]!.extra.plus(part)));
  }

  // PO checks (step 7) before any stock is written.
  let poLines = new Map<string, { item_id: string }>();
  if (p.order_id) {
    const po = await trx
      .selectFrom('purchase_order')
      .select(['status', 'vendor_id'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', p.order_id)
      .forUpdate()
      .executeTakeFirst();
    if (!po) throw notFound('purchase order', p.order_id);
    if (!['draft', 'sent', 'partially_received'].includes(po.status)) {
      throw invalidState('purchase order', po.status, 'open (draft, sent or partially received)');
    }
    if (po.vendor_id !== p.vendor_id) throw validation('Purchase vendor differs from the order vendor');
    const rows = await trx
      .selectFrom('purchase_order_line')
      .select(['id', 'item_id'])
      .where('tenant_id', '=', tenantId)
      .where('order_id', '=', p.order_id)
      .execute();
    poLines = new Map(rows.map((r) => [r.id, r]));
  }
  for (const { line } of calc) {
    if (!line.order_line_id) continue;
    const ol = poLines.get(line.order_line_id);
    if (!ol) throw validation('Line refers to an order line of another order', { lineId: line.id });
    if (ol.item_id !== line.item_id) throw validation('Line item differs from the order line item', { lineId: line.id });
  }

  // Steps 4-6: landed cost, batch, movement, balance.
  const out: PostedPurchase['lines'] = [];
  for (const x of calc) {
    const l = x.line;
    const landed = unitCost(x.lineTotalBase.plus(x.extra).dividedBy(l.qty));
    const batch = await createBatch(ctx, {
      itemId: l.item_id,
      storeId: p.store_id,
      sourceType: 'purchase',
      sourceId: p.id,
      receivedDate: p.purchase_date,
      qtyReceived: qty(l.qty),
      unitCost: landed,
    });
    await applyMovement(ctx, {
      type: 'purchase_in',
      date: p.purchase_date,
      itemId: l.item_id,
      storeId: p.store_id,
      batchId: batch.id,
      qtyDelta: dec(l.qty),
      unitCost: landed,
      docType: 'purchase',
      docId: p.id,
      docLineId: l.id,
    });
    await trx
      .updateTable('purchase_line')
      .set({
        unit_price_base: unitCost(x.unitPriceBase),
        line_total_base: money(x.lineTotalBase),
        allocated_additional_cost: money(x.extra),
        landed_unit_cost: landed,
        batch_id: batch.id,
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', l.id)
      .execute();
    if (l.order_line_id) {
      await trx
        .updateTable('purchase_order_line')
        .set({ qty_received: sql`qty_received + ${qty(l.qty)}::numeric` })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', l.order_line_id)
        .execute();
    }
    out.push({ id: l.id, batchId: batch.id, batchNo: batch.batchNo, landedUnitCost: landed, allocatedAdditionalCost: money(x.extra) });
  }

  if (p.order_id) await refreshOrderStatus(ctx, p.order_id);

  // Step 8: totals. Purchase tax (D-96, D-114): on the goods value in ETB, owed to the vendor, NOT part of landed
  // cost. Only when the tenant has tax on; the rate is copied into document_tax_line.
  const tax = await computeTax(
    ctx,
    calc.map((x) => ({ key: x.line.id, net: x.lineTotalBase, taxRateId: x.line.tax_rate_id })),
  );
  for (const x of calc) {
    await trx
      .updateTable('purchase_line')
      .set({ tax_amount: money(tax.perLine.get(x.line.id)!), tax_rate_id: tax.enabled ? x.line.tax_rate_id : null })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', x.line.id)
      .execute();
  }
  await writeTaxLines(ctx, 'purchase', p.id, tax.groups);
  const goodsTotal = calc.reduce((s, x) => s.plus(x.lineTotalBase), new D(0));
  const extraTotal = costs.reduce((s, c) => s.plus(c.amount_base), new D(0));
  const extraToVendor = costs.filter((c) => c.payable_to_vendor).reduce((s, c) => s.plus(c.amount_base), new D(0));
  const payable = goodsTotal.plus(extraToVendor).plus(tax.total);
  const number = await nextNumber(ctx, 'PUR');

  // Step 9: optional payment at purchase.
  let paid = new D(0) as Dec;
  if (opts.payment) {
    paid = dec(opts.payment.amount);
    if (!paid.greaterThan(0)) throw validation('Payment amount must be greater than zero');
    if (paid.greaterThan(payable)) {
      throw validation('Payment is more than the amount owed to the vendor', { owed: money(payable), amount: money(paid) });
    }
  }
  const paymentStatus = paidStatus(payable, paid, new D(0));

  await trx
    .updateTable('purchase')
    .set({
      number,
      status: 'posted',
      posted_at: sql`now()`,
      goods_total: money(goodsTotal),
      additional_cost_total: money(extraTotal),
      vendor_payable_total: money(payable),
      tax_total: money(tax.total),
      paid_total: money(paid),
      payment_status: paymentStatus,
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', p.id)
    .execute();

  if (opts.payment) {
    await payDocumentNow(ctx, 'purchase', p.id, p.vendor_id, p.purchase_date, {
      amount: money(paid),
      method: opts.payment.method,
      reference: opts.payment.reference ?? null,
    });
  }

  const result: PostedPurchase = {
    id: p.id,
    number,
    goodsTotal: money(goodsTotal),
    additionalCostTotal: money(extraTotal),
    vendorPayableTotal: money(payable),
    taxTotal: money(tax.total),
    paidTotal: money(paid),
    paymentStatus,
    lines: out,
  };
  await audit(ctx, 'purchase.post', 'purchase', p.id, { status: 'draft' }, { ...result });
  return result;
}

/**
 * received when every line has qty_received >= qty_ordered, else partially_received (if anything arrived).
 * After a cancelled receipt (D-107) nothing may be left: the order goes back to 'sent'. A closed or cancelled
 * order keeps its status.
 */
export async function refreshOrderStatus(ctx: EngineCtx, orderId: string): Promise<void> {
  const po = await ctx.trx
    .selectFrom('purchase_order')
    .select('status')
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', orderId)
    .executeTakeFirst();
  if (!po || po.status === 'closed' || po.status === 'cancelled') return;
  const rows = await ctx.trx
    .selectFrom('purchase_order_line')
    .select(['qty_ordered', 'qty_received'])
    .where('tenant_id', '=', ctx.tenantId)
    .where('order_id', '=', orderId)
    .execute();
  const all = rows.every((r) => dec(r.qty_received).greaterThanOrEqualTo(r.qty_ordered));
  const any = rows.some((r) => dec(r.qty_received).greaterThan(0));
  const next = any ? (all ? 'received' : 'partially_received') : po.status === 'draft' || po.status === 'sent' ? po.status : 'sent';
  if (next === po.status) return;
  await ctx.trx
    .updateTable('purchase_order')
    .set({ status: next })
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', orderId)
    .execute();
}

/** "Close remaining short": the vendor will not deliver the rest. Changes no stock. */
export async function closePurchaseOrder(ctx: EngineCtx, orderId: string): Promise<void> {
  const po = await ctx.trx
    .selectFrom('purchase_order')
    .select('status')
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', orderId)
    .forUpdate()
    .executeTakeFirst();
  if (!po) throw notFound('purchase order', orderId);
  if (!['sent', 'partially_received'].includes(po.status)) throw invalidState('purchase order', po.status, 'sent or partially received');
  await ctx.trx
    .updateTable('purchase_order')
    .set({ status: 'closed' })
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', orderId)
    .execute();
  await audit(ctx, 'purchase_order.close', 'purchase_order', orderId, { status: po.status }, { status: 'closed' });
}
