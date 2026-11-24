// Phase 4 acceptance tests for the engine (docs/04 T8, credit control, payments, void, tax, aging, statements)
// on a REAL PostgreSQL through the app role (RLS on). Tax rates here are typed by the test as a tenant would:
// the code never contains a rate.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { sql } from '@ezitrd/db';
import { dec } from '@ezitrd/shared';
import {
  aging, agingBucket, allocatePayment, cancelPurchase, cancelPurchaseReturn, partyBalance, postAdjustment,
  postPurchase, postPurchaseReturn, postSale, postSalesReturn, recordPayment, recordWithholding, statement, StockError,
  vatSummary, voidPayment, withholdingSummary, withStockRetry, type SaleOptions,
} from '../src';
import {
  balanceOf, batchById, draftAdjustment, draftPurchase, draftPurchaseReturn, draftSale, draftSalesReturn,
  footprint, makeFx, mismatches, type Fx, type SaleDraft,
} from './fixtures';

const db = inject('testDb');
let fx: Fx;

beforeAll(async () => {
  fx = await makeFx(db, 4);
});
afterAll(async () => {
  expect(await mismatches(fx)).toEqual([]);
  await fx.app.destroy();
  await fx.platform.destroy();
});

async function expectStockError(p: Promise<unknown>, code: string): Promise<StockError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(StockError);
  expect((e as StockError).code).toBe(code);
  return e as StockError;
}

const sell = (d: SaleDraft, opts?: SaleOptions) =>
  withStockRetry(() => fx.run(async (ctx) => postSale(ctx, await draftSale(fx, ctx.trx, d), opts)));

const giveStock = (itemId: string, qty: string, unitCost: string, date = fx.days(-3)) =>
  fx.run(async (ctx) => {
    const a = await draftAdjustment(fx, ctx.trx, { storeId: fx.t.storeId, date, reason: 'opening', lines: [{ itemId, qtyDelta: qty, unitCost }] });
    await postAdjustment(ctx, a);
  });

const saleRow = (id: string) =>
  fx.run(({ trx }) =>
    trx.selectFrom('sale').select(['grand_total', 'paid_total', 'credited_total', 'payment_status', 'tax_total']).where('id', '=', id).executeTakeFirstOrThrow(),
  );

const setTenant = (v: { tax_enabled?: boolean; block_over_credit_limit?: boolean; withholding_agent?: boolean }) =>
  fx.run(({ trx }) => trx.updateTable('tenant').set(v).where('id', '=', fx.t.id).execute());

describe('T8: sales return, last-consumed-first, child batch at original cost', () => {
  it('returns 5 OLED from the T7 sale: 5 from B-0104, cost 1,505.00, credit 9,450.00', async () => {
    const oled = await fx.item('T8 OLED');
    await giveStock(oled, '12', '1420', fx.days(-3)); // "B-0098"
    await giveStock(oled, '30', '1505', fx.days(-2)); // "B-0104"
    const s = await sell({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: oled, qty: '20', price: '1890' }] });
    const [oldSlice, newSlice] = s.lines[0]!.slices;
    expect(newSlice!.unitCost).toBe('1505.0000');

    const r = await withStockRetry(() =>
      fx.run(async (ctx) => postSalesReturn(ctx, await draftSalesReturn(fx, ctx.trx, { saleId: s.id, storeId: fx.t.storeId, date: fx.today, lines: [{ saleLine: 0, qty: '5' }] }))),
    );
    expect(r.creditTotal).toBe('9450.00');
    expect(r.lines[0]!.slices).toHaveLength(1);
    const sl = r.lines[0]!.slices[0]!;
    expect(sl).toMatchObject({ sourceBatchId: newSlice!.batchId, qty: '5.000', unitCost: '1505.0000' });
    const child = await batchById(fx, sl.newBatchId!);
    const parent = await batchById(fx, newSlice!.batchId);
    expect(child.unit_cost).toBe('1505.0000');
    expect(child.received_date).toBe(parent.received_date);
    expect(child.batch_no).toBe(`${parent.batch_no}-1`);
    expect(child.source_type).toBe('sales_return');
    expect(await balanceOf(fx, sl.newBatchId!)).toBe('5.000');

    // Credit settles the sale (cash sale already paid -> nothing owed -> credit stays on account).
    expect(r.appliedTotal).toBe('0.00');
    // The next return continues where the first stopped: 3 more from B-0104, then 2 from B-0098.
    const r2 = await withStockRetry(() =>
      fx.run(async (ctx) => postSalesReturn(ctx, await draftSalesReturn(fx, ctx.trx, { saleId: s.id, storeId: fx.t.storeId, date: fx.today, lines: [{ saleLine: 0, qty: '5', restock: false }] }))),
    );
    expect(r2.lines[0]!.slices.map((x) => [x.sourceBatchId, x.qty, x.newBatchId])).toEqual([
      [newSlice!.batchId, '3.000', null],
      [oldSlice!.batchId, '2.000', null],
    ]);
    // 10 of 20 returned; 11 more is refused and writes nothing.
    const before = await footprint(fx);
    const e = await expectStockError(
      fx.run(async (ctx) => postSalesReturn(ctx, await draftSalesReturn(fx, ctx.trx, { saleId: s.id, storeId: fx.t.storeId, date: fx.today, lines: [{ saleLine: 0, qty: '11' }] }))),
      'VALIDATION',
    );
    expect(e.details).toMatchObject({ sold: '20.000', alreadyReturned: '10.000' });
    expect(await footprint(fx)).toEqual(before);
  });
});

describe('cash and credit sales, credit control', () => {
  let item: string;
  beforeAll(async () => {
    item = await fx.item('CC item');
    await giveStock(item, '1000', '10');
  });

  it('a cash sale is paid in full at posting', async () => {
    const s = await sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '2', price: '25' }] });
    expect(s.paidTotal).toBe('50.00');
    expect(s.paymentStatus).toBe('paid');
    expect(s.paymentId).toBeTruthy();
    expect(await saleRow(s.id)).toMatchObject({ paid_total: '50.00', payment_status: 'paid' });
  });

  it('a credit sale needs a due date not before the sale date', async () => {
    const c = await fx.customer('No due', '100000');
    await expectStockError(sell({ storeId: fx.t.storeId, date: fx.today, customerId: c, paymentType: 'credit', lines: [{ itemId: item, qty: '1', price: '5' }] }), 'VALIDATION');
    await expectStockError(sell({ storeId: fx.t.storeId, date: fx.today, customerId: c, paymentType: 'credit', dueDate: fx.days(-1), lines: [{ itemId: item, qty: '1', price: '5' }] }), 'VALIDATION');
  });

  it('warn mode: over the limit is refused until the user confirms; part payment at sale counts', async () => {
    await setTenant({ block_over_credit_limit: false });
    const c = await fx.customer('Kebede Hardware', '1000');
    const base = { storeId: fx.t.storeId, date: fx.today, customerId: c, paymentType: 'credit' as const, dueDate: fx.days(30) };
    const s1 = await sell({ ...base, lines: [{ itemId: item, qty: '80', price: '10' }] }); // owes 800
    expect(s1.paymentStatus).toBe('unpaid');
    const before = await footprint(fx);
    const e = await expectStockError(sell({ ...base, lines: [{ itemId: item, qty: '30', price: '10' }] }), 'CREDIT_LIMIT');
    expect(e.details).toMatchObject({ mode: 'warn', limit: '1000.00', balance: '800.00', unpaid: '300.00', canOverride: true });
    expect(await footprint(fx)).toEqual(before);
    // Pay 100 at the sale: 800 + 200 = 1000, not over.
    const s2 = await sell({ ...base, lines: [{ itemId: item, qty: '30', price: '10' }] }, { payment: { amount: '100', method: 'cash' } });
    expect(s2).toMatchObject({ paidTotal: '100.00', paymentStatus: 'partial' });
    const s3 = await sell({ ...base, lines: [{ itemId: item, qty: '1', price: '10' }] }, { confirmOverLimit: true });
    expect(s3.creditCheck).toMatchObject({ over: true, confirmed: true });
    expect(await fx.run((ctx) => partyBalance(ctx, 'customer', c))).toBe('1010.00');
  });

  it('block mode: refused even when confirmed, unless the user may override', async () => {
    await setTenant({ block_over_credit_limit: true });
    try {
      const c = await fx.customer('Blocked Co', '100');
      const base = { storeId: fx.t.storeId, date: fx.today, customerId: c, paymentType: 'credit' as const, dueDate: fx.days(30) };
      const e = await expectStockError(sell({ ...base, lines: [{ itemId: item, qty: '20', price: '10' }] }, { confirmOverLimit: true }), 'CREDIT_LIMIT');
      expect(e.details).toMatchObject({ mode: 'block', canOverride: false });
      await expectStockError(sell({ ...base, lines: [{ itemId: item, qty: '20', price: '10' }] }, { canOverrideLimit: true }), 'CREDIT_LIMIT');
      const ok = await sell({ ...base, lines: [{ itemId: item, qty: '20', price: '10' }] }, { canOverrideLimit: true, confirmOverLimit: true });
      expect(ok.creditCheck).toMatchObject({ over: true, overridden: true });
      // Limit 0 = no credit at all; a cash sale is never checked.
      const cash = await fx.customer('Cash only');
      await expectStockError(sell({ ...base, customerId: cash, lines: [{ itemId: item, qty: '1', price: '10' }] }), 'CREDIT_LIMIT');
      await sell({ storeId: fx.t.storeId, date: fx.today, customerId: cash, lines: [{ itemId: item, qty: '1', price: '10' }] });
    } finally {
      await setTenant({ block_over_credit_limit: false });
    }
  });

  it('a cash sale payment must equal the total', async () => {
    await expectStockError(sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '10' }] }, { payment: { amount: '5', method: 'cash' } }), 'VALIDATION');
  });
});

describe('payments: allocation, on account, void', () => {
  let item: string;
  let cust: string;
  let x: string;
  let y: string;
  beforeAll(async () => {
    item = await fx.item('Pay item');
    await giveStock(item, '100', '1');
    cust = await fx.customer('Payer PLC', '100000');
    const base = { storeId: fx.t.storeId, date: fx.today, customerId: cust, paymentType: 'credit' as const, dueDate: fx.days(10) };
    x = (await sell({ ...base, lines: [{ itemId: item, qty: '1', price: '100' }] })).id;
    y = (await sell({ ...base, lines: [{ itemId: item, qty: '1', price: '200' }] })).id;
  });
  const pay = (amount: string, allocations: { docId: string; amount: string }[]) =>
    fx.run((ctx) => recordPayment(ctx, { direction: 'in', partyId: cust, date: fx.today, amount, method: 'bank_transfer', allocations }));

  it('allocates to several sales and refuses over-allocation', async () => {
    await expectStockError(pay('250', [{ docId: y, amount: '201' }]), 'VALIDATION'); // more than Y owes
    await expectStockError(pay('100', [{ docId: x, amount: '60' }, { docId: y, amount: '60' }]), 'VALIDATION'); // more than paid
    const other = await fx.customer('Other');
    await expectStockError(fx.run((ctx) => recordPayment(ctx, { direction: 'in', partyId: other, date: fx.today, amount: '10', method: 'cash', allocations: [{ docId: x, amount: '10' }] })), 'VALIDATION');
    const p = await pay('250', [{ docId: x, amount: '100' }, { docId: y, amount: '150' }]);
    expect(p).toMatchObject({ allocated: '250.00', unallocated: '0.00' });
    expect(await saleRow(x)).toMatchObject({ paid_total: '100.00', payment_status: 'paid' });
    expect(await saleRow(y)).toMatchObject({ paid_total: '150.00', payment_status: 'partial' });
  });

  it('money on account can be allocated later; void restores what was owed', async () => {
    const p2 = await pay('80', []);
    expect(p2.unallocated).toBe('80.00');
    expect(await fx.run((ctx) => partyBalance(ctx, 'customer', cust))).toBe('-30.00'); // 300 - 250 - 80
    const a = await fx.run((ctx) => allocatePayment(ctx, p2.id, [{ docId: y, amount: '50' }]));
    expect(a).toMatchObject({ allocated: '50.00', unallocated: '30.00' });
    expect(await saleRow(y)).toMatchObject({ paid_total: '200.00', payment_status: 'paid' });
    await expectStockError(fx.run((ctx) => allocatePayment(ctx, p2.id, [{ docId: x, amount: '31' }])), 'VALIDATION');

    const first = await fx.run(({ trx }) => trx.selectFrom('payment_allocation').select('payment_id').where('sale_id', '=', x).executeTakeFirstOrThrow());
    await expectStockError(fx.run((ctx) => voidPayment(ctx, first.payment_id, '  ')), 'VALIDATION');
    await fx.run((ctx) => voidPayment(ctx, first.payment_id, 'Cheque bounced'));
    expect(await saleRow(x)).toMatchObject({ paid_total: '0.00', payment_status: 'unpaid' });
    expect(await saleRow(y)).toMatchObject({ paid_total: '50.00', payment_status: 'partial' });
    expect(await fx.run((ctx) => partyBalance(ctx, 'customer', cust))).toBe('220.00'); // 300 - 80
    await expectStockError(fx.run((ctx) => voidPayment(ctx, first.payment_id, 'again')), 'INVALID_STATE');
  });

  it('a paid purchase can be cancelled once its payment is voided (D-107)', async () => {
    const it2 = await fx.item('Paid purchase item');
    const p = await fx.run(async (ctx) => {
      const d = await draftPurchase(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: it2, qty: '5', price: '10' }] });
      return postPurchase(ctx, d.id, { payment: { amount: '50', method: 'cash' } });
    });
    const e = await expectStockError(fx.run((ctx) => cancelPurchase(ctx, p.id, 'wrong vendor')), 'INVALID_STATE');
    expect(e.details.reason).toBe('has_payment');
    const payId = await fx.run(async ({ trx }) => (await trx.selectFrom('payment_allocation').select('payment_id').where('purchase_id', '=', p.id).executeTakeFirstOrThrow()).payment_id);
    await fx.run((ctx) => voidPayment(ctx, payId, 'entered twice'));
    await withStockRetry(() => fx.run((ctx) => cancelPurchase(ctx, p.id, 'wrong vendor')));
  });

  it('vendor payments allocate to purchases; a purchase return credit settles the purchase and comes back on cancel', async () => {
    const it3 = await fx.item('Vendor pay item');
    const p = await fx.run(async (ctx) => {
      const d = await draftPurchase(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: it3, qty: '10', price: '50' }] });
      return postPurchase(ctx, d.id);
    });
    const r = await withStockRetry(() =>
      fx.run(async (ctx) => postPurchaseReturn(ctx, await draftPurchaseReturn(fx, ctx.trx, { purchaseId: p.id, storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: it3, batchId: p.lines[0]!.batchId, qty: '2' }] }))),
    );
    expect(r).toMatchObject({ creditTotal: '100.00', appliedTotal: '100.00' });
    const row = () => fx.run(({ trx }) => trx.selectFrom('purchase').select(['credited_total', 'paid_total', 'payment_status']).where('id', '=', p.id).executeTakeFirstOrThrow());
    expect(await row()).toMatchObject({ credited_total: '100.00', payment_status: 'partial' });
    await expectStockError(fx.run((ctx) => recordPayment(ctx, { direction: 'out', partyId: fx.vendorId, date: fx.today, amount: '401', method: 'cash', allocations: [{ docId: p.id, amount: '401' }] })), 'VALIDATION');
    await fx.run((ctx) => recordPayment(ctx, { direction: 'out', partyId: fx.vendorId, date: fx.today, amount: '400', method: 'cash', allocations: [{ docId: p.id, amount: '400' }] }));
    expect(await row()).toMatchObject({ paid_total: '400.00', payment_status: 'paid' });
    await withStockRetry(() => fx.run((ctx) => cancelPurchaseReturn(ctx, r.id, 'vendor refused the goods')));
    expect(await row()).toMatchObject({ credited_total: '0.00', paid_total: '400.00', payment_status: 'partial' });
  });
});

describe('tax lines (only when the tenant turns tax on)', () => {
  let item: string;
  let vat: string;
  let wht: string;
  beforeAll(async () => {
    item = await fx.item('Tax item');
    await giveStock(item, '100', '5');
    [vat, wht] = await fx.run(async ({ trx }) => {
      const a = await trx.insertInto('tax_rate').values({ tenant_id: fx.t.id, kind: 'vat', name: 'Test VAT', rate_pct: '15' }).returning('id').executeTakeFirstOrThrow();
      const b = await trx.insertInto('tax_rate').values({ tenant_id: fx.t.id, kind: 'withholding', name: 'Test WHT', rate_pct: '2' }).returning('id').executeTakeFirstOrThrow();
      return [a.id, b.id];
    });
  });
  afterAll(() => setTenant({ tax_enabled: false }));

  const taxLines = (docId: string) =>
    fx.run(async ({ trx }) => (await sql<{ kind: string; rate_pct: string; base_amount: string; tax_amount: string }>`
      SELECT kind, rate_pct::text, base_amount::text, tax_amount::text FROM document_tax_line WHERE doc_id = ${docId}`.execute(trx)).rows);

  it('tax off: no tax rows, no tax amounts, rate dropped from the posted lines', async () => {
    await setTenant({ tax_enabled: false });
    const s = await sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '10', taxRateId: vat }] });
    expect(s.taxTotal).toBe('0.00');
    expect(await taxLines(s.id)).toEqual([]);
    const l = await fx.run(({ trx }) => trx.selectFrom('sale_line').select(['tax_rate_id', 'tax_amount']).where('sale_id', '=', s.id).executeTakeFirstOrThrow());
    expect(l).toEqual({ tax_rate_id: null, tax_amount: '0.00' });
  });

  it('tax on: one tax per rate on the summed base, split to lines by largest remainder', async () => {
    await setTenant({ tax_enabled: true });
    const s = await sell({
      storeId: fx.t.storeId, date: fx.today,
      lines: [
        { itemId: item, qty: '3', price: '33.33', taxRateId: vat },
        { itemId: item, qty: '1', price: '10.01', taxRateId: vat },
        { itemId: item, qty: '1', price: '50' },
      ],
    });
    expect(s).toMatchObject({ grandTotal: '176.50', taxTotal: '16.50', paidTotal: '176.50' });
    expect(s.lines.map((l) => l.taxAmount)).toEqual(['15.00', '1.50', '0.00']);
    expect(await taxLines(s.id)).toEqual([{ kind: 'vat', rate_pct: '15.0000', base_amount: '110.00', tax_amount: '16.50' }]);

    // Return 1 of the first line: 33.33 + 5.00 tax (same rate as the sale).
    const r = await withStockRetry(() =>
      fx.run(async (ctx) => postSalesReturn(ctx, await draftSalesReturn(fx, ctx.trx, { saleId: s.id, storeId: fx.t.storeId, date: fx.today, lines: [{ saleLine: 0, qty: '1' }] }))),
    );
    expect(r).toMatchObject({ subtotal: '33.33', taxTotal: '5.00', creditTotal: '38.33' });
    expect(await taxLines(r.id)).toEqual([{ kind: 'vat', rate_pct: '15.0000', base_amount: '33.33', tax_amount: '5.00' }]);
  });

  it('withholding is not a line tax: refused on lines (it is recorded at payment, D-123)', async () => {
    await setTenant({ tax_enabled: true });
    const e = await expectStockError(sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '10', taxRateId: wht }] }), 'VALIDATION');
    expect(e.message).toMatch(/withholding/i);
  });

  it('purchase VAT is owed to the vendor but is not part of landed cost', async () => {
    await setTenant({ tax_enabled: true });
    const it4 = await fx.item('Taxed purchase');
    const p = await fx.run(async (ctx) => {
      const d = await draftPurchase(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: it4, qty: '10', price: '100' }] });
      await ctx.trx.updateTable('purchase_line').set({ tax_rate_id: vat }).where('id', '=', d.lineIds[0]!).execute();
      return postPurchase(ctx, d.id);
    });
    expect(p).toMatchObject({ goodsTotal: '1000.00', taxTotal: '150.00', vendorPayableTotal: '1150.00' });
    expect(p.lines[0]!.landedUnitCost).toBe('100.0000');
    expect(await taxLines(p.id)).toEqual([{ kind: 'vat', rate_pct: '15.0000', base_amount: '1000.00', tax_amount: '150.00' }]);
  });

  // D-125: a return to the vendor carries the VAT of the purchase it came from (debit note mirrors the purchase).
  const taxedPurchase = async (name: string, qty: string, price: string) => {
    const itemId = await fx.item(name);
    const p = await fx.run(async (ctx) => {
      const d = await draftPurchase(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId, qty, price }] });
      await ctx.trx.updateTable('purchase_line').set({ tax_rate_id: vat }).where('id', '=', d.lineIds[0]!).execute();
      return postPurchase(ctx, d.id);
    });
    return { itemId, p };
  };
  const returnToVendor = (d: Parameters<typeof draftPurchaseReturn>[2]) =>
    withStockRetry(() => fx.run(async (ctx) => postPurchaseReturn(ctx, await draftPurchaseReturn(fx, ctx.trx, d))));
  const setVatPct = (pct: string) =>
    fx.run(({ trx }) => trx.updateTable('tax_rate').set({ rate_pct: pct }).where('id', '=', vat).execute());

  it('D-125: return to vendor adds VAT at the rate copied on the purchase, settles it, counts in the VAT summary, undone on cancel', async () => {
    await setTenant({ tax_enabled: true });
    const { itemId, p } = await taxedPurchase('Returned taxed item', '10', '100'); // 1,000 + 150 VAT
    const period = { from: fx.today, to: fx.today };
    const v0 = await fx.run((ctx) => vatSummary(ctx, period));
    // The tenant later changes the rate and turns tax off: the return still mirrors the purchase (15 %).
    await setVatPct('20');
    await setTenant({ tax_enabled: false });
    try {
      const r = await returnToVendor({ purchaseId: p.id, storeId: fx.t.storeId, date: fx.today, lines: [{ itemId, batchId: p.lines[0]!.batchId, qty: '2' }] });
      expect(r).toMatchObject({ subtotal: '200.00', taxTotal: '30.00', creditTotal: '230.00', appliedTotal: '230.00' });
      expect(await taxLines(r.id)).toEqual([{ kind: 'vat', rate_pct: '15.0000', base_amount: '200.00', tax_amount: '30.00' }]);
      const line = await fx.run(({ trx }) => trx.selectFrom('purchase_return_line').select(['credit_amount', 'tax_rate_id', 'tax_amount']).where('return_id', '=', r.id).executeTakeFirstOrThrow());
      expect(line).toEqual({ credit_amount: '200.00', tax_rate_id: vat, tax_amount: '30.00' });
      const head = await fx.run(({ trx }) => trx.selectFrom('purchase_return').select(['subtotal', 'tax_total', 'credit_total']).where('id', '=', r.id).executeTakeFirstOrThrow());
      expect(head).toEqual({ subtotal: '200.00', tax_total: '30.00', credit_total: '230.00' });
      const purchase = () => fx.run(({ trx }) => trx.selectFrom('purchase').select(['credited_total', 'payment_status']).where('id', '=', p.id).executeTakeFirstOrThrow());
      expect(await purchase()).toMatchObject({ credited_total: '230.00', payment_status: 'partial' });

      const v1 = await fx.run((ctx) => vatSummary(ctx, period));
      const diff = (a: string, b: string) => dec(a).minus(dec(b)).toFixed(2);
      expect(diff(v1.purchaseReturnsVat, v0.purchaseReturnsVat)).toBe('30.00');
      expect(diff(v1.input, v0.input)).toBe('-30.00');

      await withStockRetry(() => fx.run((ctx) => cancelPurchaseReturn(ctx, r.id, 'vendor refused the goods')));
      const v2 = await fx.run((ctx) => vatSummary(ctx, period));
      expect(v2.purchaseReturnsVat).toBe(v0.purchaseReturnsVat);
      expect(v2.input).toBe(v0.input);
      expect(await purchase()).toMatchObject({ credited_total: '0.00', payment_status: 'unpaid' });
    } finally {
      await setVatPct('15');
      await setTenant({ tax_enabled: true });
    }
  });

  it('D-125: VAT on a typed credit; batches that no taxed purchase made carry none', async () => {
    await setTenant({ tax_enabled: true });
    const { itemId, p } = await taxedPurchase('Typed credit item', '10', '100');
    const plain = await fx.item('Opening stock item');
    await giveStock(plain, '5', '40', fx.today);
    const plainBatch = await fx.run(async ({ trx }) => (await trx.selectFrom('batch').select('id').where('item_id', '=', plain).executeTakeFirstOrThrow()).id);
    const r = await returnToVendor({
      storeId: fx.t.storeId, date: fx.today,
      lines: [
        { itemId, batchId: p.lines[0]!.batchId, qty: '2', credit: '150' }, // agreed price 150 + 15 % = 22.50
        { itemId: plain, batchId: plainBatch, qty: '1' }, // opening stock: credit = batch cost 40, no VAT
      ],
    });
    expect(r).toMatchObject({ subtotal: '190.00', taxTotal: '22.50', creditTotal: '212.50', appliedTotal: '0.00' });
    expect(await taxLines(r.id)).toEqual([{ kind: 'vat', rate_pct: '15.0000', base_amount: '150.00', tax_amount: '22.50' }]);
  });

  it('D-125: a purchase posted with tax off gives a return without VAT, even with tax on now', async () => {
    await setTenant({ tax_enabled: false });
    const { itemId, p } = await taxedPurchase('Untaxed purchase item', '4', '50');
    expect(p.taxTotal).toBe('0.00');
    await setTenant({ tax_enabled: true });
    const r = await returnToVendor({ purchaseId: p.id, storeId: fx.t.storeId, date: fx.today, lines: [{ itemId, batchId: p.lines[0]!.batchId, qty: '1' }] });
    expect(r).toMatchObject({ subtotal: '50.00', taxTotal: '0.00', creditTotal: '50.00' });
    expect(await taxLines(r.id)).toEqual([]);
  });

  it('D-125: one return cannot mix purchases that copied different percentages for the same rate', async () => {
    await setTenant({ tax_enabled: true });
    const a = await taxedPurchase('Mixed rate A', '2', '100'); // 15 %
    await setVatPct('20');
    try {
      const b = await taxedPurchase('Mixed rate B', '2', '100'); // 20 %
      const e = await expectStockError(
        returnToVendor({
          storeId: fx.t.storeId, date: fx.today,
          lines: [
            { itemId: a.itemId, batchId: a.p.lines[0]!.batchId, qty: '1' },
            { itemId: b.itemId, batchId: b.p.lines[0]!.batchId, qty: '1' },
          ],
        }),
        'VALIDATION',
      );
      expect(e.message).toMatch(/separate returns/i);
    } finally {
      await setVatPct('15');
    }
  });
});

describe('withholding receipts and the VAT summary (Q12, D-114, D-123)', () => {
  let item: string;
  let vat: string;
  let wht3: string;
  let wht30: string;
  let cust: string;
  beforeAll(async () => {
    await setTenant({ tax_enabled: true });
    item = await fx.item('WHT item');
    await giveStock(item, '100', '1000');
    cust = await fx.customer('Withholding Agent PLC', '1000000');
    [vat, wht3, wht30] = await fx.run(async ({ trx }) => {
      const ids: string[] = [];
      for (const [kind, name, rate] of [['vat', 'W VAT', '15'], ['withholding', 'W 3', '3'], ['withholding', 'W 30', '30']] as const)
        ids.push((await trx.insertInto('tax_rate').values({ tenant_id: fx.t.id, kind, name, rate_pct: rate }).returning('id').executeTakeFirstOrThrow()).id);
      return ids as [string, string, string];
    });
  });
  afterAll(() => setTenant({ tax_enabled: false, withholding_agent: false }));

  const creditSale = (price: string) =>
    sell({ storeId: fx.t.storeId, date: fx.today, customerId: cust, paymentType: 'credit', dueDate: fx.days(30), lines: [{ itemId: item, qty: '1', price, taxRateId: vat }] });
  const withhold = (docId: string, extra: { taxRateId?: string; receiptNo?: string; amount?: string; direction?: 'in' | 'out' } = {}) =>
    fx.run((ctx) => recordWithholding(ctx, { direction: 'in', docId, date: fx.today, taxRateId: wht3, receiptNo: 'WH-0001', ...extra }));

  it('the customer withheld 3% of the amount before VAT; the receipt and the cash settle the sale together', async () => {
    const s = await creditSale('25000'); // 25,000 + 15% VAT = 28,750
    const w = await withhold(s.id);
    expect(w).toMatchObject({ base: '25000.00', ratePct: '3.0000', amount: '750.00' });
    const pay = await fx.run(({ trx }) => trx.selectFrom('payment').select(['method', 'reference', 'amount', 'withholding_base', 'withholding_rate_pct']).where('id', '=', w.id).executeTakeFirstOrThrow());
    expect(pay).toEqual({ method: 'withholding', reference: 'WH-0001', amount: '750.00', withholding_base: '25000.00', withholding_rate_pct: '3.0000' });
    expect(await saleRow(s.id)).toMatchObject({ paid_total: '750.00', payment_status: 'partial' });
    await fx.run((ctx) => recordPayment(ctx, { direction: 'in', partyId: cust, date: fx.today, amount: '28000', method: 'bank_transfer', allocations: [{ docId: s.id, amount: '28000' }] }));
    expect(await saleRow(s.id)).toMatchObject({ paid_total: '28750.00', payment_status: 'paid' });
  });

  it('one withholding per document; after a void it can be recorded again', async () => {
    const s = await creditSale('30000');
    const w = await withhold(s.id);
    await expectStockError(withhold(s.id, { receiptNo: 'WH-0002' }), 'INVALID_STATE');
    await fx.run((ctx) => voidPayment(ctx, w.id, 'Wrong receipt number'));
    expect(await saleRow(s.id)).toMatchObject({ paid_total: '0.00' });
    const again = await withhold(s.id, { receiptNo: 'WH-0003' });
    expect(again.amount).toBe('900.00');
  });

  it('the receipt is the fact: the amount may be typed, never more than owed; receipt number and a withholding rate are required', async () => {
    const s = await creditSale('22000'); // owes 25,300
    await expectStockError(withhold(s.id, { receiptNo: '  ' }), 'VALIDATION');
    await expectStockError(withhold(s.id, { taxRateId: vat }), 'VALIDATION');
    await expectStockError(withhold(s.id, { amount: '25300.01' }), 'VALIDATION');
    await expectStockError(withhold(s.id, { amount: '0' }), 'VALIDATION');
    const w = await withhold(s.id, { amount: '659.99' });
    expect(w).toMatchObject({ amount: '659.99', base: '22000.00' });
    // recordPayment cannot create a withholding (only recordWithholding can)
    await expectStockError(
      fx.run((ctx) => recordPayment(ctx, { direction: 'in', partyId: cust, date: fx.today, amount: '10', method: 'withholding' as never, allocations: [] })),
      'VALIDATION',
    );
  });

  it('tax off: refused', async () => {
    const s = await creditSale('21000');
    await setTenant({ tax_enabled: false });
    try {
      await expectStockError(withhold(s.id), 'VALIDATION');
    } finally {
      await setTenant({ tax_enabled: true });
    }
  });

  it('the tenant withholds from a vendor (30%, no TIN) on the purchase amount before VAT', async () => {
    const it2 = await fx.item('WHT purchase item');
    const p = await fx.run(async (ctx) => {
      const d = await draftPurchase(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: it2, qty: '10', price: '3000' }] });
      await ctx.trx.updateTable('purchase_line').set({ tax_rate_id: vat }).where('id', '=', d.lineIds[0]!).execute();
      return postPurchase(ctx, d.id);
    });
    expect(p.vendorPayableTotal).toBe('34500.00');
    // only a withholding agent may withhold from vendors (D-124)
    await expectStockError(withhold(p.id, { direction: 'out', taxRateId: wht30, receiptNo: 'OUR-001' }), 'VALIDATION');
    await setTenant({ withholding_agent: true });
    const w = await withhold(p.id, { direction: 'out', taxRateId: wht30, receiptNo: 'OUR-001' });
    expect(w).toMatchObject({ base: '30000.00', ratePct: '30.0000', amount: '9000.00' });
    const row = await fx.run(({ trx }) => trx.selectFrom('purchase').select(['paid_total', 'payment_status']).where('id', '=', p.id).executeTakeFirstOrThrow());
    expect(row).toEqual({ paid_total: '9000.00', payment_status: 'partial' });
    // a sale id is not a purchase
    const s = await creditSale('20000');
    await expectStockError(withhold(s.id, { direction: 'out' }), 'VALIDATION');
  });

  it('summaries: withholding claimable (in) and owed (out), VAT output minus input; voids excluded', async () => {
    const period = { from: fx.today, to: fx.today };
    const w0 = await fx.run((ctx) => withholdingSummary(ctx, period));
    const v0 = await fx.run((ctx) => vatSummary(ctx, period));
    const s = await creditSale('40000'); // VAT 6,000
    const w = await withhold(s.id, { receiptNo: 'SUM-1' }); // 1,200 claimable
    const voided = await withhold((await creditSale('50000')).id, { receiptNo: 'SUM-2' }); // VAT 7,500
    await fx.run((ctx) => voidPayment(ctx, voided.id, 'test'));
    const it3 = await fx.item('VAT in item');
    await fx.run(async (ctx) => {
      const d = await draftPurchase(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: it3, qty: '1', price: '10000' }] });
      await ctx.trx.updateTable('purchase_line').set({ tax_rate_id: vat }).where('id', '=', d.lineIds[0]!).execute();
      return postPurchase(ctx, d.id); // input VAT 1,500
    });
    const w1 = await fx.run((ctx) => withholdingSummary(ctx, period));
    const v1 = await fx.run((ctx) => vatSummary(ctx, period));
    const diff = (a: string, b: string) => dec(a).minus(dec(b)).toFixed(2);
    expect(diff(w1.claimable, w0.claimable)).toBe('1200.00');
    expect(diff(w1.owed, w0.owed)).toBe('0.00');
    expect(w1.receipts.some((r) => r.id === w.id && r.receiptNo === 'SUM-1')).toBe(true);
    expect(w1.receipts.some((r) => r.id === voided.id)).toBe(false);
    expect(diff(v1.output, v0.output)).toBe('13500.00');
    expect(diff(v1.input, v0.input)).toBe('1500.00');
    expect(diff(v1.net, v0.net)).toBe('12000.00');
    expect(v1.net).toBe(diff(v1.output, v1.input));
  });
});

describe('aging and statements (hand-computed fixture)', () => {
  it('agingBucket boundaries', () => {
    expect([-5, 0, 1, 30, 31, 60, 61, 90, 91].map(agingBucket)).toEqual(['current', 'current', 'd1_30', 'd1_30', 'd31_60', 'd31_60', 'd61_90', 'd61_90', 'd90_plus']);
  });

  it('buckets by due date, return credit applied, payment on account; statement runs to the same balance', async () => {
    const item = await fx.item('Aging item');
    await giveStock(item, '100', '1', fx.days(-5));
    const k = await fx.customer('Aging Co', '1000000');
    const credit = (date: string, due: string, qty: string, price: string) =>
      sell({ storeId: fx.t.storeId, date, customerId: k, paymentType: 'credit', dueDate: due, lines: [{ itemId: item, qty, price }] });
    const s1 = await credit(fx.days(-3), fx.today, '1', '1000');
    const s2 = await credit(fx.days(-2), fx.days(30), '2', '1000');
    await credit(fx.days(-1), fx.days(50), '1', '4000');
    await credit(fx.days(-1), fx.days(90), '1', '8000');
    await credit(fx.days(-1), fx.days(120), '1', '16000');
    await fx.run((ctx) => recordPayment(ctx, { direction: 'in', partyId: k, date: fx.days(-1), amount: '500', method: 'cash', allocations: [{ docId: s1.id, amount: '500' }] }));
    const r = await withStockRetry(() =>
      fx.run(async (ctx) => postSalesReturn(ctx, await draftSalesReturn(fx, ctx.trx, { saleId: s2.id, storeId: fx.t.storeId, date: fx.today, lines: [{ saleLine: 0, qty: '1' }] }))),
    );
    expect(r.appliedTotal).toBe('1000.00');
    await fx.run((ctx) => recordPayment(ctx, { direction: 'in', partyId: k, date: fx.today, amount: '300', method: 'cash', allocations: [] }));

    const rows = await fx.run((ctx) => aging(ctx, 'customer', fx.days(100)));
    const row = rows.find((x) => x.partyId === k)!;
    expect(row).toMatchObject({
      current: '16000.00', d1_30: '8000.00', d31_60: '4000.00', d61_90: '1000.00', d90_plus: '500.00',
      unapplied: '-300.00', total: '29200.00',
    });
    expect(await fx.run((ctx) => partyBalance(ctx, 'customer', k))).toBe('29200.00');

    const st = await fx.run((ctx) => statement(ctx, 'customer', k, fx.days(-2), fx.today));
    expect(st.opening).toBe('1000.00');
    expect(st.lines.map((l) => [l.type, l.amount, l.balance])).toEqual([
      ['sale', '2000.00', '3000.00'],
      ['sale', '4000.00', '7000.00'],
      ['sale', '8000.00', '15000.00'],
      ['sale', '16000.00', '31000.00'],
      ['payment', '-500.00', '30500.00'],
      ['sales_return', '-1000.00', '29500.00'],
      ['payment', '-300.00', '29200.00'],
    ]);
    expect(st.closing).toBe('29200.00');
  });
});
