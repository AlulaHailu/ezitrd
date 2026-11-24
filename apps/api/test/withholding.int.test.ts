// D-123 / D-114a / D-124 API acceptance: Settings → Tax withholding fields, customer "withholds tax", purchase
// line tax rates (input VAT), withholding info on sale / purchase views (suggestion above the threshold),
// POST /api/withholdings (in and out), payment detail, the tax summary, permissions. The arithmetic itself is
// tested in packages/stock-engine (money.int.test.ts).
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addUser,
  call,
  newTenant,
  startTestApp,
  type Session,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let T: TestTenant;
let seller: Session; // preset "sales": records payments, no reports.view, no settings
let keeper: Session; // preset "storekeeper": no payments.record
let today: string;
const ids = {} as Record<
  'main' | 'vendor' | 'item' | 'vat' | 'wht3' | 'wht30' | 'agentCust' | 'plainCust',
  string
>;

type Method = 'GET' | 'POST' | 'PATCH';
const api = (method: Method, url: string, body?: unknown, token = T.admin.token) =>
  call(env.app, { method, url, host: T.host, token, body });
async function ok(method: Method, url: string, body?: unknown, token?: string) {
  const res = await api(method, url, body, token);
  if (res.statusCode >= 300) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
  return res.json();
}
async function postedSale(customerId: string, price: string) {
  const s = (
    await ok('POST', '/api/sales', {
      customerId,
      storeId: ids.main,
      saleDate: today,
      paymentType: 'credit',
      lines: [{ itemId: ids.item, qty: '1', unitPrice: price, taxRateId: ids.vat }],
    })
  ).sale;
  return (await ok('POST', `/api/sales/${s.id}/post`, { confirmOverLimit: true })).sale;
}
async function postedPurchase(lines: object[]) {
  const p = (
    await ok('POST', '/api/purchases', {
      vendorId: ids.vendor,
      storeId: ids.main,
      purchaseDate: today,
      lines,
    })
  ).purchase;
  return (await ok('POST', `/api/purchases/${p.id}/post`, {})).purchase;
}

beforeAll(async () => {
  env = await startTestApp({ appPoolMax: 6 });
  T = await newTenant(env);
  seller = await addUser(env, T, 'sales');
  keeper = await addUser(env, T, 'storekeeper');
  const { rows } = await sql<{ today: string }>`
    SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM tenant WHERE id = ${T.id}`.execute(
    env.platform,
  );
  today = rows[0]!.today;
  // D-126: turning tax on gives the tenant the defaults VAT 15% and Withholding 3%; 30% (no TIN) is added here.
  await ok('PATCH', '/api/settings/tax', { taxEnabled: true });
  const defaults = (await ok('GET', '/api/tax-rates')).rates as { id: string; name: string }[];
  ids.vat = defaults.find((r) => r.name === 'VAT 15%')!.id;
  ids.wht3 = defaults.find((r) => r.name === 'Withholding 3%')!.id;
  ids.wht30 = (
    await ok('POST', '/api/tax-rates', { kind: 'withholding', name: 'WHT 30%', ratePct: '30' })
  ).rate.id;
  ids.main = (await ok('GET', '/api/stores')).stores[0].id;
  const pcs = (await ok('GET', '/api/units')).units[0].id;
  const cat = (await ok('POST', '/api/categories', { name: 'Goods' })).category.id;
  ids.vendor = (await ok('POST', '/api/vendors', { name: 'Big Vendor' })).vendor.id;
  ids.item = (
    await ok('POST', '/api/items', {
      sku: 'W-1',
      name: 'Widget',
      categoryId: cat,
      baseUomId: pcs,
      defaultSalePrice: '100',
      taxRateId: ids.vat,
    })
  ).item.id;
  ids.agentCust = (
    await ok('POST', '/api/customers', { name: 'Agent PLC', creditLimit: '10000000', withholdsTax: true })
  ).customer.id;
  ids.plainCust = (
    await ok('POST', '/api/customers', { name: 'Plain shop', creditLimit: '10000000' })
  ).customer.id;
  await postedPurchase([{ itemId: ids.item, qty: '1000', unitPrice: '50' }]);
}, 120_000);
afterAll(async () => env?.close());

describe('settings and customer flag', () => {
  it('Settings → Tax keeps the withholding agent flag and the goods threshold; audited; settings.manage only', async () => {
    const r = await ok('PATCH', '/api/settings/tax', {
      withholdingAgent: true,
      withholdingGoodsThreshold: '20000',
    });
    expect(r).toEqual({
      taxEnabled: true,
      withholdingAgent: true,
      withholdingGoodsThreshold: '20000.00',
      addedRates: [],
    });
    const g = await ok('GET', '/api/tax-rates');
    expect(g).toMatchObject({ withholdingAgent: true, withholdingGoodsThreshold: '20000.00' });
    expect((await api('PATCH', '/api/settings/tax', {})).statusCode).toBe(400);
    expect(
      (await api('PATCH', '/api/settings/tax', { withholdingAgent: false }, seller.token)).statusCode,
    ).toBe(403);
    const a = await env.platform
      .selectFrom('audit_log')
      .select(['after_data'])
      .where('tenant_id', '=', T.id)
      .where('action', '=', 'settings.tax_update')
      .orderBy('occurred_at', 'desc')
      .executeTakeFirstOrThrow();
    expect(a.after_data).toMatchObject({ withholdingAgent: true, withholdingGoodsThreshold: '20000.00' });
  });

  it('customer "withholds tax" is saved and shown', async () => {
    expect((await ok('GET', `/api/customers/${ids.agentCust}`)).customer.withholdsTax).toBe(true);
    expect((await ok('GET', `/api/customers/${ids.plainCust}`)).customer.withholdsTax).toBe(false);
  });
});

describe('purchase line tax (input VAT, D-114a)', () => {
  it("omitted = the item's rate; null = none; VAT is owed to the vendor and shown on the purchase", async () => {
    const p = await postedPurchase([
      { itemId: ids.item, qty: '10', unitPrice: '100' },
      { itemId: ids.item, qty: '10', unitPrice: '100', taxRateId: null },
    ]);
    expect(p.lines.map((l: { taxRate: { id: string } | null }) => l.taxRate?.id ?? null)).toEqual([
      ids.vat,
      null,
    ]);
    expect(p).toMatchObject({ taxTotal: '150.00', vendorPayableTotal: '2150.00', outstanding: '2150.00' });
    expect(p.taxLines).toEqual([{ kind: 'vat', ratePct: '15.0000', base: '1000.00', tax: '150.00' }]);
  });
});

describe('withholding receipts (D-123, D-124)', () => {
  it('sale view: suggested for a withholding customer above the threshold, with base x rate per rate', async () => {
    const s = await postedSale(ids.agentCust, '25000'); // 25,000 + VAT 3,750
    expect(s.withholding).toMatchObject({
      receipt: null,
      base: '25000.00',
      canRecord: true,
      suggested: true,
      rates: [
        { id: ids.wht3, ratePct: '3.0000', amount: '750.00' },
        { id: ids.wht30, ratePct: '30.0000', amount: '7500.00' },
      ],
    });
    expect((await postedSale(ids.agentCust, '20000')).withholding.suggested).toBe(false); // not above 20,000
    const plain = await postedSale(ids.plainCust, '25000');
    expect(plain.withholding).toMatchObject({ canRecord: true, suggested: false });
  });

  it('records a customer receipt (sales user); it settles part of the sale and shows on the payment', async () => {
    const s = await postedSale(ids.agentCust, '30000');
    const res = await api(
      'POST',
      '/api/withholdings',
      { direction: 'in', docId: s.id, date: today, taxRateId: ids.wht3, receiptNo: 'WH-123' },
      seller.token,
    );
    expect(res.statusCode, res.body).toBe(201);
    const pay = res.json().payment;
    expect(pay).toMatchObject({
      method: 'withholding',
      reference: 'WH-123',
      amount: '900.00',
      withholding: { base: '30000.00', ratePct: '3.0000' },
      party: { kind: 'customer', id: ids.agentCust },
    });
    const after = (await ok('GET', `/api/sales/${s.id}`)).sale;
    expect(after).toMatchObject({ paidTotal: '900.00', outstanding: '33600.00', paymentStatus: 'partial' });
    expect(after.withholding).toMatchObject({
      receipt: { id: pay.id, receiptNo: 'WH-123', amount: '900.00' },
      canRecord: false,
      suggested: false,
    });
    expect(after.payments[0]).toMatchObject({ method: 'withholding', reference: 'WH-123' });
    // one live receipt per document
    const again = await api('POST', '/api/withholdings', {
      direction: 'in',
      docId: s.id,
      date: today,
      taxRateId: ids.wht3,
      receiptNo: 'WH-124',
    });
    expect(again.statusCode).toBe(409);
    // the normal payment form cannot create one
    const viaPayments = await api('POST', '/api/payments', {
      direction: 'in',
      partyId: ids.agentCust,
      date: today,
      amount: '1',
      method: 'withholding',
    });
    expect(viaPayments.statusCode).toBe(400);
  });

  it('typed amount, validation and permissions', async () => {
    const s = await postedSale(ids.plainCust, '10000');
    const body = { direction: 'in', docId: s.id, date: today, taxRateId: ids.wht3, receiptNo: 'R-1' };
    expect((await api('POST', '/api/withholdings', body, keeper.token)).statusCode).toBe(403);
    expect((await api('POST', '/api/withholdings', { ...body, receiptNo: ' ' })).statusCode).toBe(400);
    expect((await api('POST', '/api/withholdings', { ...body, taxRateId: ids.vat })).statusCode).toBe(400);
    expect((await api('POST', '/api/withholdings', { ...body, amount: '11500.01' })).statusCode).toBe(400);
    const typed = await api('POST', '/api/withholdings', { ...body, amount: '299.50' });
    expect(typed.statusCode, typed.body).toBe(201);
    expect(typed.json().payment.amount).toBe('299.50');
  });

  it('purchase: only as a withholding agent; the receipt settles part of what we owe the vendor', async () => {
    const p = await postedPurchase([{ itemId: ids.item, qty: '300', unitPrice: '100' }]); // 30,000 + VAT 4,500
    expect(p.withholding).toMatchObject({ base: '30000.00', canRecord: true, suggested: true });
    const body = { direction: 'out', docId: p.id, date: today, taxRateId: ids.wht30, receiptNo: 'OUR-1' };
    await ok('PATCH', '/api/settings/tax', { withholdingAgent: false });
    try {
      expect((await ok('GET', `/api/purchases/${p.id}`)).purchase.withholding.canRecord).toBe(false);
      expect((await api('POST', '/api/withholdings', body)).statusCode).toBe(400);
    } finally {
      await ok('PATCH', '/api/settings/tax', { withholdingAgent: true });
    }
    const res = await api('POST', '/api/withholdings', body);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().payment).toMatchObject({
      direction: 'out',
      amount: '9000.00',
      party: { kind: 'vendor' },
    });
    const after = (await ok('GET', `/api/purchases/${p.id}`)).purchase;
    expect(after).toMatchObject({ paidTotal: '9000.00', outstanding: '25500.00' });
    expect(after.payments).toHaveLength(1);
  });

  it('tax off: no withholding info, recording refused', async () => {
    const s = await postedSale(ids.plainCust, '5000');
    await ok('PATCH', '/api/settings/tax', { taxEnabled: false });
    try {
      expect((await ok('GET', `/api/sales/${s.id}`)).sale.withholding).toBeNull();
      const r = await api('POST', '/api/withholdings', {
        direction: 'in',
        docId: s.id,
        date: today,
        taxRateId: ids.wht3,
        receiptNo: 'OFF',
      });
      expect(r.statusCode).toBe(400);
    } finally {
      await ok('PATCH', '/api/settings/tax', { taxEnabled: true });
    }
  });
});

describe('return to vendor carries the purchase VAT (D-125)', () => {
  it('posted return shows goods credit, VAT per rate and the credit with VAT; settles the purchase', async () => {
    const p = await postedPurchase([{ itemId: ids.item, qty: '10', unitPrice: '200' }]); // 2,000 + VAT 300
    const draft = (
      await ok('POST', '/api/purchase-returns', {
        purchaseId: p.id,
        vendorId: ids.vendor,
        storeId: ids.main,
        returnDate: today,
        lines: [{ itemId: ids.item, purchaseLineId: p.lines[0].id, qty: '3' }],
      })
    ).purchaseReturn;
    expect(draft).toMatchObject({ subtotal: '0.00', taxTotal: '0.00', taxLines: [] });
    const r = (await ok('POST', `/api/purchase-returns/${draft.id}/post`)).purchaseReturn;
    expect(r).toMatchObject({ subtotal: '600.00', taxTotal: '90.00', creditTotal: '690.00' });
    expect(r.taxLines).toEqual([{ kind: 'vat', ratePct: '15.0000', base: '600.00', tax: '90.00' }]);
    expect(r.lines[0]).toMatchObject({ creditAmount: '600.00', taxAmount: '90.00' });
    const after = (await ok('GET', `/api/purchases/${p.id}`)).purchase;
    expect(after.outstanding).toBe('1610.00'); // 2,300 - 690
  });
});

describe('tax summary (GET /api/reports/tax)', () => {
  it('VAT output minus input and withholding claimable / owed for the period; reports.view only', async () => {
    const url = `/api/reports/tax?from=${today}&to=${today}`;
    const r = await ok('GET', url);
    // Hand check against the database: posted documents and live receipts of today.
    const { rows } = await sql<{ output: string; input: string; claim: string; owed: string }>`
      SELECT
        (SELECT coalesce(sum(tax_total), 0) FROM sale WHERE tenant_id = ${T.id} AND status = 'posted' AND sale_date = ${today})::numeric(18,2)::text AS output,
        ((SELECT coalesce(sum(tax_total), 0) FROM purchase WHERE tenant_id = ${T.id} AND status = 'posted' AND purchase_date = ${today})
         - (SELECT coalesce(sum(tax_total), 0) FROM purchase_return WHERE tenant_id = ${T.id} AND status = 'posted' AND return_date = ${today}))::numeric(18,2)::text AS input,
        (SELECT coalesce(sum(amount), 0) FROM payment WHERE tenant_id = ${T.id} AND method = 'withholding' AND status = 'posted' AND direction = 'in')::numeric(18,2)::text AS claim,
        (SELECT coalesce(sum(amount), 0) FROM payment WHERE tenant_id = ${T.id} AND method = 'withholding' AND status = 'posted' AND direction = 'out')::numeric(18,2)::text AS owed`.execute(
      env.platform,
    );
    const x = rows[0]!;
    expect(r.taxEnabled).toBe(true);
    expect(r.vat).toMatchObject({ output: x.output, input: x.input, purchaseReturnsVat: '90.00' });
    expect(Number(r.vat.output)).toBeGreaterThan(0);
    expect(r.withholding).toMatchObject({ claimable: x.claim, owed: x.owed });
    expect(r.withholding.receipts.map((w: { receiptNo: string }) => w.receiptNo).sort()).toEqual([
      'OUR-1',
      'R-1',
      'WH-123',
    ]);
    expect((await api('GET', url, undefined, seller.token)).statusCode).toBe(403);
    expect((await api('GET', `/api/reports/tax?from=${today}&to=2000-01-01`)).statusCode).toBe(400);
  });
});
