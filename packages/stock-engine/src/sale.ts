// postSale (docs/04): FIFO stock, COGS, tax lines (when the tenant has tax on), credit control and payment at
// sale (cash sales are paid in full at posting). Number given at posting (gapless series, e-invoice readiness).
// Lock order: sale row -> customer row (credit check) -> stock balances (items ascending, FIFO).
import { sql } from '@ezitrd/db';
import { D, dec, money, round2, type Dec } from '@ezitrd/shared';
import { partyBalance } from './balances';
import { planConsumption } from './consume';
import { invalidState, notFound, StockError, validation } from './errors';
import { sliceCost } from './fifo';
import { applyMovement, audit, checkPostingDate, nextNumber, type EngineCtx } from './ledger';
import { payDocumentNow, type PaymentMethod } from './payment';
import { paymentStatus } from './settle';
import { computeTax, writeTaxLines } from './tax';

export interface SaleOptions {
  /** Cash sale: optional (method defaults to cash; an amount, if given, must equal the total). Credit sale: optional part payment. */
  payment?: { amount?: string; method: PaymentMethod; reference?: string | null };
  /** The user saw the credit-limit warning and wants to go ahead. */
  confirmOverLimit?: boolean;
  /** The user has sales.override_credit_limit (needed in block mode, together with confirmOverLimit). */
  canOverrideLimit?: boolean;
}

export interface CreditCheck {
  limit: string;
  balance: string; // before this sale
  unpaid: string; // this sale's unpaid part
  over: boolean;
  confirmed: boolean;
  overridden: boolean;
}

export interface PostedSale {
  id: string;
  number: string;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  grandTotal: string;
  cogsTotal: string;
  paidTotal: string;
  paymentStatus: 'unpaid' | 'partial' | 'paid';
  paymentId: string | null;
  creditCheck: CreditCheck | null;
  lines: {
    id: string;
    lineTotal: string;
    taxAmount: string;
    cogs: string;
    slices: { batchId: string; qty: string; unitCost: string }[];
  }[];
}

export async function postSale(ctx: EngineCtx, saleId: string, opts: SaleOptions = {}): Promise<PostedSale> {
  const { trx, tenantId } = ctx;
  const s = await trx
    .selectFrom('sale')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', saleId)
    .forUpdate()
    .executeTakeFirst();
  if (!s) throw notFound('sale', saleId);
  if (s.status !== 'draft') throw invalidState('sale', s.status, 'draft');
  if (s.payment_type === 'credit') {
    if (!s.due_date) throw validation('A credit sale needs a due date');
    if (s.due_date < s.sale_date) throw validation('The due date cannot be before the sale date');
  }
  await checkPostingDate(ctx, s.sale_date);

  const lines = await trx
    .selectFrom('sale_line')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('sale_id', '=', saleId)
    .orderBy('line_no')
    .orderBy('id')
    .execute();
  if (lines.length === 0) throw validation('A sale needs at least one line');

  // Amounts first (nothing written yet): net per line, tax, totals, payment.
  const nets = new Map<string, Dec>();
  let subtotal = new D(0) as Dec;
  let net = new D(0) as Dec;
  for (const l of lines) {
    const gross = round2(dec(l.qty).times(l.unit_price));
    const lineNet = round2(dec(l.qty).times(l.unit_price).times(new D(100).minus(l.discount_pct)).dividedBy(100));
    nets.set(l.id, lineNet);
    subtotal = subtotal.plus(gross);
    net = net.plus(lineNet);
  }
  const tax = await computeTax(
    ctx,
    lines.map((l) => ({ key: l.id, net: nets.get(l.id)!, taxRateId: l.tax_rate_id })),
  );
  const grand = net.plus(tax.total);

  let paid = new D(0) as Dec;
  if (s.payment_type === 'cash') {
    if (opts.payment?.amount !== undefined && !dec(opts.payment.amount).equals(grand)) {
      throw validation('A cash sale is paid in full: the payment must equal the total', {
        total: money(grand),
        amount: money(opts.payment.amount),
      });
    }
    paid = grand;
  } else if (opts.payment) {
    paid = dec(opts.payment.amount ?? '0');
    if (!paid.greaterThan(0) || !paid.equals(paid.toDecimalPlaces(2))) {
      throw validation('Payment amount must be more than zero (2 decimals)');
    }
    if (paid.greaterThan(grand)) throw validation('Payment is more than the sale total', { total: money(grand), amount: money(paid) });
  }

  // Credit control (D-41, D-112): only when part of the sale stays unpaid. The customer row lock serialises two
  // credit sales of the same customer, so both cannot slip under the limit together.
  let creditCheck: CreditCheck | null = null;
  const unpaid = grand.minus(paid);
  if (unpaid.greaterThan(0)) {
    const { rows } = await sql<{ credit_limit: string; block: boolean }>`
      SELECT c.credit_limit::text AS credit_limit, t.block_over_credit_limit AS block
      FROM customer c JOIN tenant t ON t.id = c.tenant_id
      WHERE c.tenant_id = ${tenantId} AND c.id = ${s.customer_id} FOR UPDATE OF c`.execute(trx);
    const c = rows[0];
    if (!c) throw notFound('customer', s.customer_id);
    const balance = dec(await partyBalance(ctx, 'customer', s.customer_id));
    const over = balance.plus(unpaid).greaterThan(c.credit_limit);
    const confirmed = !!opts.confirmOverLimit;
    const overridden = over && c.block && confirmed && !!opts.canOverrideLimit;
    if (over && (c.block ? !overridden : !confirmed)) {
      throw new StockError('CREDIT_LIMIT', 'This sale takes the customer over the credit limit', {
        mode: c.block ? 'block' : 'warn',
        limit: money(c.credit_limit),
        balance: money(balance),
        unpaid: money(unpaid),
        canOverride: c.block ? !!opts.canOverrideLimit : true,
      });
    }
    creditCheck = { limit: money(c.credit_limit), balance: money(balance), unpaid: money(unpaid), over, confirmed, overridden };
  }

  const plan = await planConsumption(
    ctx,
    s.store_id,
    lines.map((l) => ({ lineId: l.id, itemId: l.item_id, qty: l.qty })),
  );

  let cogsTotal = new D(0) as Dec;
  const out: PostedSale['lines'] = [];
  for (const l of lines) {
    const slices = plan.get(l.id)!;
    for (const sl of slices) {
      await trx
        .insertInto('sale_line_batch')
        .values({ tenant_id: tenantId, sale_line_id: l.id, batch_id: sl.batchId, qty: sl.qty, unit_cost: sl.unitCost })
        .execute();
      await applyMovement(ctx, {
        type: 'sale_out',
        date: s.sale_date,
        itemId: l.item_id,
        storeId: s.store_id,
        batchId: sl.batchId,
        qtyDelta: dec(sl.qty).negated(),
        unitCost: sl.unitCost,
        docType: 'sale',
        docId: s.id,
        docLineId: l.id,
      });
    }
    const cogs = sliceCost(slices);
    const lineTax = tax.perLine.get(l.id)!;
    await trx
      .updateTable('sale_line')
      .set({
        line_total: money(nets.get(l.id)!),
        cogs: money(cogs),
        tax_amount: money(lineTax),
        tax_rate_id: tax.enabled ? l.tax_rate_id : null, // tax off: the posted line claims no rate (D-90)
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', l.id)
      .execute();
    cogsTotal = cogsTotal.plus(cogs);
    out.push({ id: l.id, lineTotal: money(nets.get(l.id)!), taxAmount: money(lineTax), cogs: money(cogs), slices });
  }

  const number = await nextNumber(ctx, 'SAL');
  const status = paymentStatus(grand, paid, new D(0));
  await trx
    .updateTable('sale')
    .set({
      number,
      status: 'posted',
      posted_at: sql`now()`,
      subtotal: money(subtotal),
      discount_total: money(subtotal.minus(net)),
      tax_total: money(tax.total),
      grand_total: money(grand),
      cogs_total: money(cogsTotal),
      paid_total: money(paid),
      payment_status: status,
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', s.id)
    .execute();
  await writeTaxLines(ctx, 'sale', s.id, tax.groups);

  let paymentId: string | null = null;
  if (paid.greaterThan(0)) {
    paymentId = await payDocumentNow(ctx, 'sale', s.id, s.customer_id, s.sale_date, {
      amount: money(paid),
      method: opts.payment?.method ?? 'cash',
      reference: opts.payment?.reference ?? null,
    });
  }

  const result: PostedSale = {
    id: s.id,
    number,
    subtotal: money(subtotal),
    discountTotal: money(subtotal.minus(net)),
    taxTotal: money(tax.total),
    grandTotal: money(grand),
    cogsTotal: money(cogsTotal),
    paidTotal: money(paid),
    paymentStatus: status,
    paymentId,
    creditCheck,
    lines: out,
  };
  await audit(ctx, 'sale.post', 'sale', s.id, { status: 'draft' }, {
    number,
    grandTotal: result.grandTotal,
    taxTotal: result.taxTotal,
    cogsTotal: result.cogsTotal,
    paidTotal: result.paidTotal,
    creditCheck,
  });
  return result;
}
