// Phase 4 API acceptance: price resolution (D-118), cash and credit sales, credit-limit warn / block / override,
// cost visibility (margin hidden without reports.cost_margin), sales returns, payments (record, allocate, void),
// aging, statements, payables, tax on / off. The arithmetic itself is tested in packages/stock-engine.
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
let seller: Session; // preset "sales": sells, returns, records payments; no price override, no cost, no credit override
let keeper: Session;
let today: string;
let inDays: (n: number) => string;
const ids = {} as Record<
  'main' | 'vendor' | 'oled' | 'charger' | 'cat' | 'pcs' | 'group' | 'kebede' | 'walkin',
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
async function onHand(itemId: string): Promise<string> {
  const rows = (await ok('GET', `/api/stock/on-hand?storeId=${ids.main}&includeZero=true`)).rows as {
    item: { id: string };
    qty: string;
  }[];
  return rows.find((r) => r.item.id === itemId)?.qty ?? 'missing';
}
const sale = (customerId: string, paymentType: 'cash' | 'credit', lines: object[], token?: string) =>
  api('POST', '/api/sales', { customerId, storeId: ids.main, saleDate: today, paymentType, lines }, token);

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
  inDays = (n: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  ids.main = (await ok('GET', '/api/stores')).stores[0].id;
  ids.pcs = (await ok('GET', '/api/units')).units[0].id;
  ids.cat = (await ok('POST', '/api/categories', { name: 'Screens' })).category.id;
  ids.vendor = (await ok('POST', '/api/vendors', { name: 'Shenzhen Parts' })).vendor.id;
  ids.group = (await ok('POST', '/api/customer-groups', { name: 'Wholesale', discountPct: '5' })).group.id;
  ids.oled = (
    await ok('POST', '/api/items', {
      sku: 'OLED-1',
      name: 'OLED screen',
      categoryId: ids.cat,
      baseUomId: ids.pcs,
      defaultSalePrice: '1500',
      groupPrices: [{ groupId: ids.group, price: '1400' }],
    })
  ).item.id;
  ids.charger = (
    await ok('POST', '/api/items', {
      sku: 'CHG-1',
      name: 'Charger',
      categoryId: ids.cat,
      baseUomId: ids.pcs,
      defaultSalePrice: '300',
    })
  ).item.id;
  ids.kebede = (
    await ok('POST', '/api/customers', {
      name: 'Kebede Hardware',
      groupId: ids.group,
      creditLimit: '5000',
      paymentTermsDays: 30,
    })
  ).customer.id;
  ids.walkin = (await ok('POST', '/api/customers', { name: 'Walk-in' })).customer.id;
  const p = (
    await ok('POST', '/api/purchases', {
      vendorId: ids.vendor,
      storeId: ids.main,
      purchaseDate: today,
      lines: [
        { itemId: ids.oled, qty: '10', unitPrice: '1000' },
        { itemId: ids.charger, qty: '20', unitPrice: '200' },
      ],
    })
  ).purchase;
  await ok('POST', `/api/purchases/${p.id}/post`, {});
}, 120_000);
afterAll(async () => env?.close());

describe('prices (D-118)', () => {
  it('group price wins; otherwise default price with the group discount', async () => {
    const r = await ok(
      'GET',
      `/api/customers/${ids.kebede}/prices?itemIds=${ids.oled},${ids.charger}`,
      undefined,
      seller.token,
    );
    const by = Object.fromEntries(r.prices.map((p: { itemId: string }) => [p.itemId, p]));
    expect(by[ids.oled]).toMatchObject({ price: '1400.00', discountPct: '0.00', source: 'group' });
    expect(by[ids.charger]).toMatchObject({ price: '300.00', discountPct: '5.00', source: 'default' });
  });

  it('without sales.override_price a different price or discount is refused (403); with it, allowed', async () => {
    expect(
      (await sale(ids.walkin, 'cash', [{ itemId: ids.oled, qty: '1', unitPrice: '1200' }], seller.token))
        .statusCode,
    ).toBe(403);
    expect(
      (await sale(ids.walkin, 'cash', [{ itemId: ids.oled, qty: '1', discountPct: '10' }], seller.token))
        .statusCode,
    ).toBe(403);
    const same = await sale(
      ids.walkin,
      'cash',
      [{ itemId: ids.oled, qty: '1', unitPrice: '1500' }],
      seller.token,
    );
    expect(same.statusCode).toBe(201);
    const admin = await sale(ids.walkin, 'cash', [{ itemId: ids.oled, qty: '1', unitPrice: '1200' }]);
    expect(admin.statusCode).toBe(201);
    expect(admin.json().sale.lines[0].unitPrice).toBe('1200.00');
  });

  it('a storekeeper cannot sell', async () => {
    expect((await sale(ids.walkin, 'cash', [{ itemId: ids.oled, qty: '1' }], keeper.token)).statusCode).toBe(
      403,
    );
  });
});

describe('cash sale', () => {
  let saleId: string;
  it('posts paid in full, takes stock, gets a number and a payment', async () => {
    const draft = (await sale(ids.walkin, 'cash', [{ itemId: ids.oled, qty: '2' }], seller.token)).json()
      .sale;
    expect(draft).toMatchObject({ status: 'draft', number: null, dueDate: null, grandTotal: '3000.00' });
    saleId = draft.id;
    const posted = await ok('POST', `/api/sales/${saleId}/post`, {}, seller.token);
    expect(posted.sale).toMatchObject({
      status: 'posted',
      grandTotal: '3000.00',
      paidTotal: '3000.00',
      outstanding: '0.00',
      paymentStatus: 'paid',
      taxLines: [],
    });
    expect(posted.sale.number).toMatch(/^SAL-/);
    expect(posted.sale.payments).toHaveLength(1);
    expect(posted.sale.payments[0]).toMatchObject({ amount: '3000.00', method: 'cash' });
    expect(await onHand(ids.oled)).toBe('8.000');
  });

  it('COGS and margin only with reports.cost_margin (API omits the fields)', async () => {
    const asSeller = (await ok('GET', `/api/sales/${saleId}`, undefined, seller.token)).sale;
    expect(asSeller).not.toHaveProperty('cogsTotal');
    expect(asSeller).not.toHaveProperty('margin');
    expect(asSeller.lines[0]).not.toHaveProperty('cogs');
    const asAdmin = (await ok('GET', `/api/sales/${saleId}`)).sale;
    expect(asAdmin).toMatchObject({ cogsTotal: '2000.00', margin: '1000.00' });
    expect(asAdmin.lines[0].cogs).toBe('2000.00');
  });

  it('a posted sale cannot be edited, posted again or discarded', async () => {
    expect((await api('PATCH', `/api/sales/${saleId}`, { note: 'x' })).statusCode).toBe(409);
    expect((await api('POST', `/api/sales/${saleId}/post`, {})).statusCode).toBe(409);
    expect((await api('POST', `/api/sales/${saleId}/discard`)).statusCode).toBe(409);
  });

  it('discarding a draft needs sales.cancel (D-113)', async () => {
    const d = (await sale(ids.walkin, 'cash', [{ itemId: ids.oled, qty: '1' }], seller.token)).json().sale;
    expect((await api('POST', `/api/sales/${d.id}/discard`, undefined, seller.token)).statusCode).toBe(403);
    expect((await ok('POST', `/api/sales/${d.id}/discard`)).sale.status).toBe('cancelled');
  });
});

let creditSaleId: string;
let smallSaleId: string;
describe('credit sale and credit control (D-41, D-112)', () => {
  it('warn mode: refused with CREDIT_LIMIT until the user confirms', async () => {
    const draft = (
      await sale(
        ids.kebede,
        'credit',
        [
          { itemId: ids.charger, qty: '10' }, // 300 less 5% = 2850.00
          { itemId: ids.oled, qty: '3' }, // group price 1400 = 4200.00
        ],
        seller.token,
      )
    ).json().sale;
    creditSaleId = draft.id;
    expect(draft.dueDate).toBe(inDays(30));
    expect(draft.grandTotal).toBe('7050.00');
    const refused = await api('POST', `/api/sales/${creditSaleId}/post`, {}, seller.token);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({
      code: 'CREDIT_LIMIT',
      details: { mode: 'warn', limit: '5000.00', balance: '0.00', unpaid: '7050.00', canOverride: true },
    });
    const posted = await ok(
      'POST',
      `/api/sales/${creditSaleId}/post`,
      { confirmOverLimit: true },
      seller.token,
    );
    expect(posted.sale).toMatchObject({ status: 'posted', outstanding: '7050.00', paymentStatus: 'unpaid' });
    expect(posted.creditCheck).toMatchObject({ over: true, confirmed: true });
  });

  it('block mode: confirming is not enough without sales.override_credit_limit', async () => {
    await ok('PATCH', '/api/settings/sales', { blockOverCreditLimit: true });
    expect((await ok('GET', '/api/settings/sales')).blockOverCreditLimit).toBe(true);
    const d = (await sale(ids.kebede, 'credit', [{ itemId: ids.charger, qty: '1' }], seller.token)).json()
      .sale;
    smallSaleId = d.id;
    const refused = await api('POST', `/api/sales/${d.id}/post`, { confirmOverLimit: true }, seller.token);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({ mode: 'block', canOverride: false });
    const posted = await ok('POST', `/api/sales/${d.id}/post`, { confirmOverLimit: true });
    expect(posted.creditCheck).toMatchObject({ over: true, overridden: true });
    await ok('PATCH', '/api/settings/sales', { blockOverCreditLimit: false });
  });

  it('Settings -> Sales needs settings.manage', async () => {
    expect(
      (await api('PATCH', '/api/settings/sales', { blockOverCreditLimit: true }, seller.token)).statusCode,
    ).toBe(403);
  });

  it('a part payment at posting needs payments.record on a credit sale; cash sales are paid by definition', async () => {
    const d = (await sale(ids.walkin, 'credit', [{ itemId: ids.charger, qty: '1' }])).json().sale;
    await ok('PATCH', `/api/customers/${ids.walkin}`, { creditLimit: '100000' });
    const posted = await ok(
      'POST',
      `/api/sales/${d.id}/post`,
      { payment: { amount: '100', method: 'bank_transfer' } },
      seller.token,
    );
    expect(posted.sale).toMatchObject({
      grandTotal: '300.00',
      paidTotal: '100.00',
      paymentStatus: 'partial',
    });
    const p = await ok(
      'POST',
      '/api/payments',
      {
        direction: 'in',
        partyId: ids.walkin,
        date: today,
        amount: '200',
        method: 'cash',
        allocations: [{ docId: d.id, amount: '200' }],
      },
      seller.token,
    );
    expect(p.payment.unallocated).toBe('0.00');
  });
});

describe('sales returns (D-113)', () => {
  it('credits the customer, restocks only what is restocked, settles the sale first', async () => {
    const s = (await ok('GET', `/api/sales/${creditSaleId}`)).sale;
    const chg = s.lines.find((l: { item: { id: string } }) => l.item.id === ids.charger);
    const oled = s.lines.find((l: { item: { id: string } }) => l.item.id === ids.oled);
    const before = { chg: await onHand(ids.charger), oled: await onHand(ids.oled) };
    const draft = (
      await ok(
        'POST',
        '/api/sales-returns',
        {
          saleId: creditSaleId,
          returnDate: today,
          lines: [
            { saleLineId: chg.id, qty: '2' },
            { saleLineId: oled.id, qty: '1', restock: false },
          ],
        },
        seller.token,
      )
    ).salesReturn;
    expect(draft).toMatchObject({ status: 'draft', customer: { id: ids.kebede }, subtotal: '1970.00' });
    expect(draft.lines[0]).toMatchObject({ unitPrice: '300.00', discountPct: '5.00', returnable: '10.000' });
    const posted = (await ok('POST', `/api/sales-returns/${draft.id}/post`, undefined, seller.token))
      .salesReturn;
    expect(posted).toMatchObject({
      status: 'posted',
      creditTotal: '1970.00',
      appliedTotal: '1970.00',
      onAccount: '0.00',
    });
    expect(posted.number).toMatch(/^SRT-/);
    expect(await onHand(ids.charger)).toBe((Number(before.chg) + 2).toFixed(3));
    expect(await onHand(ids.oled)).toBe(before.oled); // damaged: no stock back
    const after = (await ok('GET', `/api/sales/${creditSaleId}`)).sale;
    expect(after).toMatchObject({ creditedTotal: '1970.00', outstanding: '5080.00' });
    expect(after.returns).toHaveLength(1);
  });

  it('cannot return more than was sold, across returns', async () => {
    const s = (await ok('GET', `/api/sales/${creditSaleId}`)).sale;
    const chg = s.lines.find((l: { item: { id: string } }) => l.item.id === ids.charger);
    const d = (
      await ok('POST', '/api/sales-returns', {
        saleId: creditSaleId,
        returnDate: today,
        lines: [{ saleLineId: chg.id, qty: '9' }],
      })
    ).salesReturn;
    expect(d.lines[0].returnable).toBe('8.000');
    const res = await api('POST', `/api/sales-returns/${d.id}/post`);
    expect(res.statusCode).toBe(400);
    expect((await ok('POST', `/api/sales-returns/${d.id}/discard`)).salesReturn.status).toBe('cancelled');
  });

  it('a draft sale cannot be returned; a line of another sale is refused', async () => {
    const d = (await sale(ids.walkin, 'cash', [{ itemId: ids.oled, qty: '1' }])).json().sale;
    const r1 = await api('POST', '/api/sales-returns', {
      saleId: d.id,
      returnDate: today,
      lines: [{ saleLineId: d.lines[0].id, qty: '1' }],
    });
    expect(r1.statusCode).toBe(400);
    const r2 = await api('POST', '/api/sales-returns', {
      saleId: creditSaleId,
      returnDate: today,
      lines: [{ saleLineId: d.lines[0].id, qty: '1' }],
    });
    expect(r2.statusCode).toBe(400);
  });
});

describe('payments (D-115, D-116)', () => {
  let payId: string;
  it('records with an allocation; the rest stays on account and shows in open items', async () => {
    const p = (
      await ok(
        'POST',
        '/api/payments',
        {
          direction: 'in',
          partyId: ids.kebede,
          date: today,
          amount: '3000',
          method: 'bank_transfer',
          reference: 'CBE-123',
          allocations: [{ docId: creditSaleId, amount: '2000' }],
        },
        seller.token,
      )
    ).payment;
    payId = p.id;
    expect(p).toMatchObject({
      amount: '3000.00',
      allocated: '2000.00',
      unallocated: '1000.00',
      status: 'posted',
    });
    expect(p.number).toMatch(/^PAY-/);
    const open = await ok('GET', `/api/customers/${ids.kebede}/open-items`, undefined, seller.token);
    expect(open.documents.map((d: { id: string; outstanding: string }) => [d.id, d.outstanding])).toEqual([
      [creditSaleId, '3080.00'],
      [smallSaleId, '285.00'],
    ]);
    expect(open.onAccount).toEqual([expect.objectContaining({ id: payId, unallocated: '1000.00' })]);
  });

  it('allocates later; over-allocation is refused', async () => {
    const over = await api('POST', `/api/payments/${payId}/allocate`, {
      allocations: [{ docId: smallSaleId, amount: '286' }],
    });
    expect(over.statusCode).toBe(400);
    const p = (
      await ok('POST', `/api/payments/${payId}/allocate`, {
        allocations: [{ docId: smallSaleId, amount: '285' }],
      })
    ).payment;
    expect(p).toMatchObject({ allocated: '2285.00', unallocated: '715.00' });
    expect((await ok('GET', `/api/sales/${smallSaleId}`)).sale.paymentStatus).toBe('paid');
  });

  it('a vendor purchase cannot be paid from a customer payment', async () => {
    const purchases = (await ok('GET', '/api/purchases')).purchases;
    const res = await api('POST', `/api/payments/${payId}/allocate`, {
      allocations: [{ docId: purchases[0].id, amount: '1' }],
    });
    expect(res.statusCode).toBe(400);
  });

  it('void needs a reason and puts the money back on the documents', async () => {
    expect((await api('POST', `/api/payments/${payId}/void`, { reason: ' ' })).statusCode).toBe(400);
    const v = (await ok('POST', `/api/payments/${payId}/void`, { reason: 'Bounced' }, seller.token)).payment;
    expect(v).toMatchObject({ status: 'void', unallocated: '0.00', voided: { reason: 'Bounced' } });
    expect((await ok('GET', `/api/sales/${creditSaleId}`)).sale.outstanding).toBe('5080.00');
    expect((await ok('GET', `/api/sales/${smallSaleId}`)).sale.outstanding).toBe('285.00');
    expect((await api('POST', `/api/payments/${payId}/void`, { reason: 'again' })).statusCode).toBe(409);
  });

  it('payments list filters by direction; viewers can read but not record', async () => {
    const viewer = await addUser(env, T, 'viewer');
    const list = (await ok('GET', '/api/payments?direction=in', undefined, viewer.token)).payments;
    expect(list.every((p: { direction: string }) => p.direction === 'in')).toBe(true);
    expect(list.length).toBeGreaterThan(0);
    const res = await api(
      'POST',
      '/api/payments',
      {
        direction: 'in',
        partyId: ids.kebede,
        date: today,
        amount: '1',
        method: 'cash',
      },
      viewer.token,
    );
    expect(res.statusCode).toBe(403);
  });
});

describe('receivables, statements, payables (D-117)', () => {
  it('aging row total equals the customer balance; zero balances are left out', async () => {
    const r = await ok('GET', '/api/receivables');
    expect(r.asOf).toBe(today);
    const kebede = r.rows.find((x: { partyId: string }) => x.partyId === ids.kebede);
    // 7050 + 285 - 1970 (return) - 0 (payment voided)
    expect(kebede).toMatchObject({ total: '5365.00', current: '5365.00', overdue: '0.00' });
    expect(r.rows.find((x: { partyId: string }) => x.partyId === ids.walkin)).toBeUndefined();
    expect(r.totals.total).toBe('5365.00');
  });

  it('as of 45 days later the credit sales are 1-30 days overdue', async () => {
    const r = await ok('GET', `/api/receivables?asOf=${inDays(45)}`);
    const kebede = r.rows.find((x: { partyId: string }) => x.partyId === ids.kebede);
    expect(kebede).toMatchObject({ d1_30: '5365.00', overdue: '5365.00' });
  });

  it('statement: opening, lines with running balance, closing', async () => {
    const s = await ok('GET', `/api/customers/${ids.kebede}/statement?from=${today}&to=${today}`);
    expect(s.opening).toBe('0.00');
    expect(s.closing).toBe('5365.00');
    expect(s.lines.map((l: { type: string }) => l.type).sort()).toEqual(['sale', 'sale', 'sales_return']);
    const later = await ok('GET', `/api/customers/${ids.kebede}/statement?from=${inDays(1)}&to=${inDays(2)}`);
    expect(later).toMatchObject({ opening: '5365.00', lines: [], closing: '5365.00' });
    expect(
      (await api('GET', `/api/customers/${ids.kebede}/statement?from=${inDays(2)}&to=${today}`)).statusCode,
    ).toBe(400);
  });

  it('payables: what we owe the vendor', async () => {
    const r = await ok('GET', '/api/payables');
    expect(r.rows.find((x: { partyId: string }) => x.partyId === ids.vendor).total).toBe('14000.00');
    const s = await ok('GET', `/api/vendors/${ids.vendor}/statement?from=${today}&to=${today}`);
    expect(s.closing).toBe('14000.00');
  });

  it('reports need reports.view (sales role has none)', async () => {
    expect((await api('GET', '/api/receivables', undefined, seller.token)).statusCode).toBe(403);
  });
});

describe('tax off / on (D-42, D-90, D-114)', () => {
  it('tax off: a tax rate on a line is refused and no tax rows exist', async () => {
    const res = await sale(ids.walkin, 'cash', [{ itemId: ids.charger, qty: '1', taxRateId: ids.cat }]);
    expect(res.statusCode).toBe(400);
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM document_tax_line WHERE tenant_id = ${T.id}`.execute(env.platform);
    expect(rows[0]!.n).toBe(0);
  });

  it('tax on: tax per rate on posting, added to the total', async () => {
    await ok('PATCH', '/api/settings/tax', { taxEnabled: true });
    const rate = (await ok('POST', '/api/tax-rates', { kind: 'vat', name: 'VAT', ratePct: '15' })).rate;
    const d = (await sale(ids.walkin, 'cash', [{ itemId: ids.charger, qty: '1', taxRateId: rate.id }])).json()
      .sale;
    expect(d.lines[0].taxRate.id).toBe(rate.id);
    const posted = (await ok('POST', `/api/sales/${d.id}/post`, {})).sale;
    expect(posted).toMatchObject({ grandTotal: '345.00', taxTotal: '45.00', paidTotal: '345.00' });
    expect(posted.taxLines).toEqual([expect.objectContaining({ kind: 'vat', base: '300.00', tax: '45.00' })]);
    await ok('PATCH', '/api/settings/tax', { taxEnabled: false });
  });
});
