// Withholding receipts and tax summaries (Q12, D-114, D-123).
//
// Withholding (income tax) is kept by the PAYER from the amount before VAT, and the payer gives a withholding
// receipt instead of that cash. It is recorded as a payment with method 'withholding', allocated to one posted
// document:
//   in  = our customer withheld: the receipt settles part of the sale; we claim it back from the government.
//   out = we withheld from our vendor: the receipt settles part of the purchase; we owe it to the government.
// The rate comes from the tenant's own tax_rate rows (kind 'withholding'); the amount is suggested as
// base x rate (half-up, 2 dp) but may be typed, because the receipt from the customer is the fact. One live
// receipt per document; void it (voidPayment) to record it again. Only while tax is on.
//
// VAT summary (owner, 2026-11-24): VAT payable = output VAT (posted sales minus posted customer returns) minus
// input VAT (posted purchases minus posted vendor returns), by document date.
import { sql } from '@ezitrd/db';
import { D, dec, money, type Dec } from '@ezitrd/shared';
import { StockError, validation } from './errors';
import { audit, checkPostingDate, type EngineCtx } from './ledger';
import { insertPayment, type PaymentDirection } from './payment';
import { lockDocMoney, refreshDocMoney, type MoneyDoc } from './settle';
import { taxEnabled } from './tax';

export interface WithholdingInput {
  direction: PaymentDirection; // in: docId is a sale; out: docId is a purchase
  docId: string;
  date: string;
  taxRateId: string; // a tax_rate of kind 'withholding'
  receiptNo: string;
  amount?: string; // default: base x rate
  note?: string | null;
}

export interface RecordedWithholding {
  id: string;
  number: string;
  base: string;
  ratePct: string;
  amount: string;
}

const docOf = (direction: PaymentDirection): MoneyDoc => (direction === 'in' ? 'sale' : 'purchase');

/** Amount before VAT (and any other line tax) of a posted sale or purchase, in ETB. */
async function baseOf(ctx: EngineCtx, doc: MoneyDoc, id: string): Promise<Dec> {
  const { rows } =
    doc === 'sale'
      ? await sql<{ b: string }>`SELECT (grand_total - tax_total)::text AS b FROM sale WHERE tenant_id = ${ctx.tenantId} AND id = ${id}`.execute(ctx.trx)
      : await sql<{ b: string }>`SELECT (vendor_payable_total - tax_total)::text AS b FROM purchase WHERE tenant_id = ${ctx.tenantId} AND id = ${id}`.execute(ctx.trx);
  return dec(rows[0]!.b);
}

/** The live (posted) withholding receipt of a document, if any. */
export async function liveWithholding(ctx: EngineCtx, doc: MoneyDoc, id: string): Promise<string | null> {
  const col = doc === 'sale' ? sql.ref('pa.sale_id') : sql.ref('pa.purchase_id');
  const { rows } = await sql<{ id: string }>`
    SELECT p.id FROM payment_allocation pa
    JOIN payment p ON p.tenant_id = pa.tenant_id AND p.id = pa.payment_id
    WHERE pa.tenant_id = ${ctx.tenantId} AND ${col} = ${id} AND p.method = 'withholding' AND p.status = 'posted'
    LIMIT 1`.execute(ctx.trx);
  return rows[0]?.id ?? null;
}

export async function recordWithholding(ctx: EngineCtx, input: WithholdingInput): Promise<RecordedWithholding> {
  if (!(await taxEnabled(ctx))) throw validation('Withholding needs tax to be turned on (Settings → Tax)');
  const receiptNo = input.receiptNo.trim();
  if (receiptNo.length === 0 || receiptNo.length > 100) throw validation('The withholding receipt number is required');
  await checkPostingDate(ctx, input.date);
  if (input.direction === 'out') {
    // Only a withholding agent may keep tax back from its vendors (D-124).
    const t = await ctx.trx.selectFrom('tenant').select('withholding_agent').where('id', '=', ctx.tenantId).executeTakeFirstOrThrow();
    if (!t.withholding_agent) throw validation('Turn on "We withhold tax from vendors" in Settings → Tax first');
  }

  const rate = await ctx.trx
    .selectFrom('tax_rate')
    .select(['kind', 'rate_pct', 'is_active'])
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', input.taxRateId)
    .executeTakeFirst();
  if (!rate || rate.kind !== 'withholding' || !rate.is_active) throw validation('Choose an active withholding rate', { taxRateId: input.taxRateId });

  const doc = docOf(input.direction);
  const m = await lockDocMoney(ctx, doc, input.docId).catch((e: unknown) => {
    // Same answer for unknown and foreign ids (D-102).
    if (e instanceof StockError && e.code === 'NOT_FOUND') throw validation(`Unknown ${doc}`, { docId: input.docId });
    throw e;
  });
  if (m.status !== 'posted') throw validation(`Only a posted ${doc} can have a withholding receipt`, { docId: input.docId });
  if (!m.partyId) throw validation('A sale without a customer cannot have a withholding receipt', { docId: input.docId });
  if (await liveWithholding(ctx, doc, input.docId)) throw new StockError('INVALID_STATE', `This ${doc} already has a withholding receipt. Void it first to record another.`, { docId: input.docId });

  const base = await baseOf(ctx, doc, input.docId);
  const suggested = base.times(dec(rate.rate_pct)).dividedBy(100).toDecimalPlaces(2, D.ROUND_HALF_UP) as Dec;
  const amount = input.amount === undefined ? suggested : dec(input.amount);
  if (!amount.greaterThan(0) || !amount.equals(amount.toDecimalPlaces(2))) throw validation('The withheld amount must be more than zero (2 decimals)');
  if (amount.greaterThan(m.outstanding)) {
    throw validation(`The withheld amount is more than the ${doc} still owes`, { outstanding: money(m.outstanding), amount: money(amount) });
  }

  const pay = await insertPayment(ctx, {
    direction: input.direction,
    partyId: m.partyId,
    date: input.date,
    amount: money(amount),
    method: 'withholding',
    reference: receiptNo,
    note: input.note ?? null,
    withholding: { base: money(base), ratePct: rate.rate_pct },
  });
  await ctx.trx
    .insertInto('payment_allocation')
    .values({
      tenant_id: ctx.tenantId,
      payment_id: pay.id,
      sale_id: doc === 'sale' ? input.docId : null,
      purchase_id: doc === 'purchase' ? input.docId : null,
      amount: money(amount),
    })
    .execute();
  await refreshDocMoney(ctx, doc, input.docId);

  const result: RecordedWithholding = { id: pay.id, number: pay.number, base: money(base), ratePct: rate.rate_pct, amount: money(amount) };
  await audit(ctx, 'payment.withholding', 'payment', pay.id, null, { ...result, direction: input.direction, docId: input.docId, receiptNo, date: input.date });
  return result;
}

export interface Period {
  from: string;
  to: string;
}

export interface WithholdingReceipt {
  id: string;
  number: string;
  direction: PaymentDirection;
  date: string;
  receiptNo: string;
  partyName: string;
  docId: string;
  docNumber: string | null;
  base: string;
  ratePct: string;
  amount: string;
}

export interface WithholdingSummary {
  claimable: string; // in: withheld by customers, to claim from the government
  owed: string; // out: withheld from vendors, to pay to the government
  receipts: WithholdingReceipt[];
}

/** Posted (not voided) withholding receipts dated in the period, oldest first. */
export async function withholdingSummary(ctx: EngineCtx, period: Period): Promise<WithholdingSummary> {
  const { rows } = await sql<{
    id: string; number: string; direction: PaymentDirection; date: string; receipt_no: string; party_name: string;
    doc_id: string; doc_number: string | null; base: string; rate_pct: string; amount: string;
  }>`
    SELECT p.id, p.number, p.direction, p.payment_date::text AS date, p.reference AS receipt_no,
           coalesce(c.name, v.name) AS party_name,
           coalesce(pa.sale_id, pa.purchase_id) AS doc_id, coalesce(s.number, pu.number) AS doc_number,
           p.withholding_base::text AS base, p.withholding_rate_pct::text AS rate_pct, p.amount::text AS amount
    FROM payment p
    JOIN payment_allocation pa ON pa.tenant_id = p.tenant_id AND pa.payment_id = p.id
    LEFT JOIN customer c ON c.tenant_id = p.tenant_id AND c.id = p.customer_id
    LEFT JOIN vendor v ON v.tenant_id = p.tenant_id AND v.id = p.vendor_id
    LEFT JOIN sale s ON s.tenant_id = p.tenant_id AND s.id = pa.sale_id
    LEFT JOIN purchase pu ON pu.tenant_id = p.tenant_id AND pu.id = pa.purchase_id
    WHERE p.tenant_id = ${ctx.tenantId} AND p.method = 'withholding' AND p.status = 'posted'
      AND p.payment_date BETWEEN ${period.from} AND ${period.to}
    ORDER BY p.payment_date, p.number`.execute(ctx.trx);
  let claimable = new D(0) as Dec;
  let owed = new D(0) as Dec;
  for (const r of rows) {
    if (r.direction === 'in') claimable = claimable.plus(dec(r.amount));
    else owed = owed.plus(dec(r.amount));
  }
  return {
    claimable: money(claimable),
    owed: money(owed),
    receipts: rows.map((r) => ({
      id: r.id, number: r.number, direction: r.direction, date: r.date, receiptNo: r.receipt_no, partyName: r.party_name,
      docId: r.doc_id, docNumber: r.doc_number, base: r.base, ratePct: r.rate_pct, amount: r.amount,
    })),
  };
}

export interface VatSummary {
  salesVat: string;
  salesReturnsVat: string;
  purchasesVat: string;
  purchaseReturnsVat: string;
  output: string; // salesVat - salesReturnsVat
  input: string; // purchasesVat - purchaseReturnsVat
  net: string; // output - input: positive = to pay, negative = carried forward / refund
}

/** VAT of posted documents dated in the period (cancelled documents excluded). */
export async function vatSummary(ctx: EngineCtx, period: Period): Promise<VatSummary> {
  const { rows } = await sql<{ doc_type: string; vat: string }>`
    SELECT t.doc_type, coalesce(sum(t.tax_amount), 0)::text AS vat
    FROM document_tax_line t
    LEFT JOIN sale s             ON t.doc_type = 'sale'            AND s.tenant_id = t.tenant_id AND s.id = t.doc_id
    LEFT JOIN sales_return sr    ON t.doc_type = 'sales_return'    AND sr.tenant_id = t.tenant_id AND sr.id = t.doc_id
    LEFT JOIN purchase p         ON t.doc_type = 'purchase'        AND p.tenant_id = t.tenant_id AND p.id = t.doc_id
    LEFT JOIN purchase_return pr ON t.doc_type = 'purchase_return' AND pr.tenant_id = t.tenant_id AND pr.id = t.doc_id
    WHERE t.tenant_id = ${ctx.tenantId} AND t.kind = 'vat'
      AND coalesce(s.status, sr.status, p.status, pr.status) = 'posted'
      AND coalesce(s.sale_date, sr.return_date, p.purchase_date, pr.return_date) BETWEEN ${period.from} AND ${period.to}
    GROUP BY t.doc_type`.execute(ctx.trx);
  const of = (t: string) => dec(rows.find((r) => r.doc_type === t)?.vat ?? '0');
  const output = of('sale').minus(of('sales_return'));
  const input = of('purchase').minus(of('purchase_return'));
  return {
    salesVat: money(of('sale')),
    salesReturnsVat: money(of('sales_return')),
    purchasesVat: money(of('purchase')),
    purchaseReturnsVat: money(of('purchase_return')),
    output: money(output),
    input: money(input),
    net: money(output.minus(input)),
  };
}
