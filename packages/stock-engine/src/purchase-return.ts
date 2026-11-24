// postPurchaseReturn (docs/04): goods back to the vendor from a named batch, at that batch's cost.
// Vendor credit defaults to the GOODS price (qty x unit_price_base), not the landed cost (D-94).
// D-125: VAT is added on top of each line's goods credit at the rate COPIED on the purchase that made the batch
// (document_tax_line), like a sales return mirrors its sale; lines from batches no taxed purchase made carry none.
import { sql } from '@ezitrd/db';
import { D, dec, money, round2, type Dec } from '@ezitrd/shared';
import { planConsumption } from './consume';
import { invalidState, notFound, validation } from './errors';
import { applyMovement, audit, checkPostingDate, nextNumber, type EngineCtx } from './ledger';
import { lockDocMoney, refreshDocMoney } from './settle';
import { computeTax, writeTaxLines } from './tax';

export async function postPurchaseReturn(
  ctx: EngineCtx,
  returnId: string,
): Promise<{ id: string; number: string; subtotal: string; taxTotal: string; creditTotal: string; appliedTotal: string }> {
  const { trx, tenantId } = ctx;
  const r = await trx
    .selectFrom('purchase_return')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', returnId)
    .forUpdate()
    .executeTakeFirst();
  if (!r) throw notFound('purchase return', returnId);
  if (r.status !== 'draft') throw invalidState('purchase return', r.status, 'draft');
  await checkPostingDate(ctx, r.return_date);

  if (r.purchase_id) {
    const p = await trx
      .selectFrom('purchase')
      .select(['status', 'vendor_id'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', r.purchase_id)
      .forUpdate() // purchase before stock rows, same order as cancelPurchase
      .executeTakeFirst();
    if (!p) throw notFound('purchase', r.purchase_id);
    if (p.status !== 'posted') throw invalidState('purchase', p.status, 'posted');
    if (p.vendor_id !== r.vendor_id) throw validation('Return vendor differs from the purchase vendor');
  }

  const lines = await trx
    .selectFrom('purchase_return_line as l')
    .innerJoin('batch as b', (j) => j.onRef('b.tenant_id', '=', 'l.tenant_id').onRef('b.id', '=', 'l.batch_id'))
    .leftJoin('purchase_line as pl', (j) => j.onRef('pl.tenant_id', '=', 'l.tenant_id').onRef('pl.batch_id', '=', 'l.batch_id'))
    .select([
      'l.id', 'l.item_id', 'l.batch_id', 'l.qty', 'l.credit_amount', 'l.purchase_line_id',
      'b.item_id as batch_item_id', 'b.unit_cost as batch_unit_cost',
      'pl.id as batch_purchase_line_id', 'pl.purchase_id as batch_purchase_id', 'pl.unit_price_base',
      'pl.tax_rate_id as pl_tax_rate_id',
    ])
    .where('l.tenant_id', '=', tenantId)
    .where('l.return_id', '=', returnId)
    .orderBy('l.line_no')
    .orderBy('l.id')
    .execute();
  if (lines.length === 0) throw validation('A purchase return needs at least one line');

  for (const l of lines) {
    if (l.batch_item_id !== l.item_id) throw validation('Line item differs from the batch item', { lineId: l.id });
    if (l.purchase_line_id && l.purchase_line_id !== l.batch_purchase_line_id) {
      throw validation('The batch was not created by that purchase line', { lineId: l.id });
    }
    if (r.purchase_id && l.batch_purchase_id && l.batch_purchase_id !== r.purchase_id) {
      throw validation('The batch belongs to another purchase', { lineId: l.id });
    }
  }

  // Lock and check quantities (batch must have the stock in the return's store) before writing anything.
  const plan = await planConsumption(
    ctx,
    r.store_id,
    lines.map((l) => ({ lineId: l.id, itemId: l.item_id, qty: l.qty, batchId: l.batch_id })),
  );

  // Goods credit per line: typed, else the purchase price, else (no purchase line) the batch cost.
  const credits = new Map<string, Dec>();
  for (const l of lines) {
    credits.set(
      l.id,
      l.credit_amount !== null ? dec(l.credit_amount) : round2(dec(l.qty).times(l.unit_price_base ?? l.batch_unit_cost)),
    );
  }

  // D-125: the rate each line carries = its purchase line's rate as copied on that purchase. One rate id must have
  // one percentage within a return (it could differ if the tenant edited the rate between two purchases).
  const purchaseIds = [...new Set(lines.map((l) => l.batch_purchase_id).filter((x): x is string => x !== null))];
  const copied = new Map<string, string>(); // `${purchaseId}|${rateId}` -> pct
  if (purchaseIds.length > 0) {
    const { rows } = await sql<{ doc_id: string; tax_rate_id: string; rate_pct: string }>`
      SELECT doc_id, tax_rate_id, rate_pct::text FROM document_tax_line
      WHERE tenant_id = ${tenantId} AND doc_type = 'purchase' AND tax_rate_id IS NOT NULL
        AND doc_id IN (${sql.join(purchaseIds)})`.execute(trx);
    for (const x of rows) copied.set(`${x.doc_id}|${x.tax_rate_id}`, x.rate_pct);
  }
  const rateOf = new Map<string, string | null>(); // line id -> rate id
  const ratePct = new Map<string, string>(); // rate id -> pct
  for (const l of lines) {
    const pct = l.batch_purchase_id && l.pl_tax_rate_id ? copied.get(`${l.batch_purchase_id}|${l.pl_tax_rate_id}`) : undefined;
    if (pct === undefined) {
      rateOf.set(l.id, null);
      continue;
    }
    const seen = ratePct.get(l.pl_tax_rate_id!);
    if (seen !== undefined && !dec(seen).equals(dec(pct))) {
      throw validation('These goods came from purchases taxed at different percentages of the same rate. Make separate returns.', { lineId: l.id });
    }
    ratePct.set(l.pl_tax_rate_id!, pct);
    rateOf.set(l.id, l.pl_tax_rate_id);
  }
  const tax = await computeTax(
    ctx,
    lines.map((l) => ({ key: l.id, net: credits.get(l.id)!, taxRateId: rateOf.get(l.id)! })),
    ratePct,
  );

  let subtotal = new D(0) as Dec;
  for (const l of lines) {
    const [slice] = plan.get(l.id)!; // one batch => one slice
    await applyMovement(ctx, {
      type: 'purchase_return_out',
      date: r.return_date,
      itemId: l.item_id,
      storeId: r.store_id,
      batchId: l.batch_id,
      qtyDelta: dec(l.qty).negated(),
      unitCost: slice!.unitCost,
      docType: 'purchase_return',
      docId: r.id,
      docLineId: l.id,
    });
    const credit = credits.get(l.id)!;
    await trx
      .updateTable('purchase_return_line')
      .set({
        unit_cost: slice!.unitCost,
        credit_amount: money(credit),
        tax_rate_id: rateOf.get(l.id)!,
        tax_amount: money(tax.perLine.get(l.id)!),
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', l.id)
      .execute();
    subtotal = subtotal.plus(credit);
  }
  const creditTotal = subtotal.plus(tax.total);

  // The credit first settles what the linked purchase still owes (D-112); the rest stays on account.
  let applied = new D(0) as Dec;
  if (r.purchase_id) {
    const owed = (await lockDocMoney(ctx, 'purchase', r.purchase_id)).outstanding;
    applied = D.max(0, D.min(creditTotal, owed));
  }
  const number = await nextNumber(ctx, 'PRT');
  await trx
    .updateTable('purchase_return')
    .set({
      number,
      status: 'posted',
      subtotal: money(subtotal),
      tax_total: money(tax.total),
      credit_total: money(creditTotal),
      applied_total: money(applied),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', r.id)
    .execute();
  await writeTaxLines(ctx, 'purchase_return', r.id, tax.groups);
  if (r.purchase_id) await refreshDocMoney(ctx, 'purchase', r.purchase_id);
  const result = {
    subtotal: money(subtotal),
    taxTotal: money(tax.total),
    creditTotal: money(creditTotal),
    appliedTotal: money(applied),
  };
  await audit(ctx, 'purchase_return.post', 'purchase_return', r.id, { status: 'draft' }, { number, ...result });
  return { id: r.id, number, ...result };
}
