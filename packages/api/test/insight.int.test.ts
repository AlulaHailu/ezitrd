// Phase 5 acceptance (Insight): reports match hand-computed fixtures (fast movers, ABC, slow/dead stock),
// reminders fire once per condition, clear when resolved and come back as a new episode, are shown only to the
// roles allowed to see them, the daily digest goes out once per user per day, and the job processes every tenant
// on its own (never across tenants). Dashboard widgets by permission.
import { sql, withTenant } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syncReminders } from '../src/insight/reminders';
import { sendDigests } from '../src/insight/digest';
import { runJobsOnce } from '../src/platform/jobs';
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
let R: TestTenant; // reports fixture
let M: TestTenant; // reminders fixture
let seller: Session; // sales preset: payments.view, customers.view, stock.view; no vendors/orders/reports
let keeper: Session; // storekeeper preset: stock.view, orders.view, vendors.view; no payments/reports
let today: string;
const day = (n: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

type Method = 'GET' | 'POST' | 'PATCH';
function api(t: TestTenant, method: Method, url: string, body?: unknown, token = t.admin.token) {
  return call(env.app, { method, url, host: t.host, token, body });
}
async function ok(t: TestTenant, method: Method, url: string, body?: unknown, token?: string) {
  const res = await api(t, method, url, body, token);
  if (res.statusCode >= 300) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
  return res.statusCode === 204 ? null : res.json();
}

/** Catalog basics for a tenant: main store, first unit, one category. */
async function basics(t: TestTenant) {
  await ok(t, 'PATCH', '/api/settings/stock', { backdateWindowDays: 400 });
  const main = (await ok(t, 'GET', '/api/stores')).stores[0].id as string;
  const pcs = (await ok(t, 'GET', '/api/units')).units[0].id as string;
  const cat = (await ok(t, 'POST', '/api/categories', { name: 'Goods' })).category.id as string;
  const item = async (name: string, reorder?: string) =>
    (
      await ok(t, 'POST', '/api/items', {
        sku: name.toUpperCase().replace(/\s/g, '-'),
        name,
        categoryId: cat,
        baseUomId: pcs,
        defaultSalePrice: '1',
        ...(reorder ? { reorder: [{ storeId: main, minQty: reorder }] } : {}),
      })
    ).item.id as string;
  const adjust = async (date: string, reason: string, lines: object[]) => {
    const a = (
      await ok(t, 'POST', '/api/adjustments', { storeId: main, adjustmentDate: date, reason, lines })
    ).adjustment;
    await ok(t, 'POST', `/api/adjustments/${a.id}/post`, {});
  };
  const sell = async (
    customerId: string,
    date: string,
    lines: { itemId: string; qty: string; unitPrice: string }[],
    credit?: { dueDate: string },
  ) => {
    const s = (
      await ok(t, 'POST', '/api/sales', {
        customerId,
        storeId: main,
        saleDate: date,
        paymentType: credit ? 'credit' : 'cash',
        ...(credit ? { dueDate: credit.dueDate } : {}),
        lines,
      })
    ).sale;
    return (await ok(t, 'POST', `/api/sales/${s.id}/post`, credit ? {} : { payment: { method: 'cash' } }))
      .sale;
  };
  return { main, item, adjust, sell };
}

type Key =
  | 'rMain'
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'mMain'
  | 'P'
  | 'Q'
  | 'R'
  | 'Z'
  | 'K'
  | 'S1'
  | 'S2'
  | 'S3'
  | 'V'
  | 'PUR'
  | 'PO';
const ids = {} as Record<Key, string>;

beforeAll(async () => {
  env = await startTestApp({ appPoolMax: 6 });
  R = await newTenant(env);
  M = await newTenant(env);
  seller = await addUser(env, M, 'sales');
  keeper = await addUser(env, M, 'storekeeper');
  const { rows } = await sql<{ today: string }>`
    SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM tenant WHERE id = ${R.id}`.execute(
    env.platform,
  );
  today = rows[0]!.today;

  // ---- Reports fixture (tenant R). Costs: A 10, B 20, C 5, D 8, E 100, F 10. ----
  {
    const r = await basics(R);
    ids.rMain = r.main;
    for (const n of ['A Alpha', 'B Bravo', 'C Charlie', 'D Delta', 'E Echo', 'F Foxtrot'])
      ids[n[0] as Key] = await r.item(n);
    await r.adjust(day(-200), 'opening', [
      { itemId: ids.A, qtyDelta: '100', unitCost: '10' },
      { itemId: ids.B, qtyDelta: '100', unitCost: '20' },
      { itemId: ids.C, qtyDelta: '50', unitCost: '5' },
      { itemId: ids.D, qtyDelta: '40', unitCost: '8' },
      { itemId: ids.E, qtyDelta: '10', unitCost: '100' },
      { itemId: ids.F, qtyDelta: '5', unitCost: '10' },
    ]);
    const walkin = (await ok(R, 'POST', '/api/customers', { name: 'Walk-in buyer' })).customer.id;
    const s1 = await r.sell(walkin, day(-5), [
      { itemId: ids.A, qty: '30', unitPrice: '50' },
      { itemId: ids.B, qty: '5', unitPrice: '100' },
    ]);
    await r.sell(walkin, day(-10), [
      { itemId: ids.A, qty: '10', unitPrice: '50' },
      { itemId: ids.C, qty: '4', unitPrice: '25' },
    ]);
    await r.sell(walkin, day(-40), [{ itemId: ids.B, qty: '20', unitPrice: '100' }]);
    await r.sell(walkin, day(-60), [{ itemId: ids.D, qty: '10', unitPrice: '30' }]);
    const aLine = s1.lines.find((l: { item: { id: string } }) => l.item.id === ids.A).id;
    const ret = (
      await ok(R, 'POST', '/api/sales-returns', {
        saleId: s1.id,
        returnDate: day(-3),
        lines: [{ saleLineId: aLine, qty: '5' }],
      })
    ).salesReturn;
    await ok(R, 'POST', `/api/sales-returns/${ret.id}/post`, {});
    await r.adjust(day(-1), 'damage', [{ itemId: ids.F, qtyDelta: '-5' }]); // F: out of stock, never sold
  }

  // ---- Reminders fixture (tenant M) ----
  {
    const m = await basics(M);
    ids.mMain = m.main;
    ids.P = await m.item('P Papa', '30'); // 20 on hand, minimum 30 -> below minimum
    ids.Q = await m.item('Q Quebec', '5');
    ids.R = await m.item('R Romeo');
    ids.Z = await m.item('Z Zulu');
    await m.adjust(day(-30), 'opening', [
      { itemId: ids.P, qtyDelta: '20', unitCost: '10' },
      { itemId: ids.Q, qtyDelta: '10', unitCost: '10' },
      { itemId: ids.R, qtyDelta: '3', unitCost: '10' },
    ]);
    await m.adjust(day(-2), 'loss', [{ itemId: ids.R, qtyDelta: '-3' }]); // R out of stock
    ids.K = (
      await ok(M, 'POST', '/api/customers', {
        name: 'Kebede Hardware',
        creditLimit: '100000',
        paymentTermsDays: 30,
      })
    ).customer.id;
    ids.S1 = (
      await m.sell(ids.K, day(-20), [{ itemId: ids.Q, qty: '2', unitPrice: '100' }], { dueDate: day(-5) })
    ).id;
    ids.S2 = (
      await m.sell(ids.K, day(-1), [{ itemId: ids.Q, qty: '1', unitPrice: '100' }], { dueDate: day(2) })
    ).id;
    ids.S3 = (
      await m.sell(ids.K, day(-1), [{ itemId: ids.Q, qty: '1', unitPrice: '100' }], { dueDate: day(10) })
    ).id;
    ids.V = (await ok(M, 'POST', '/api/vendors', { name: 'Addis Supplies' })).vendor.id;
    const pur = (
      await ok(M, 'POST', '/api/purchases', {
        vendorId: ids.V,
        storeId: m.main,
        purchaseDate: day(-10),
        dueDate: day(1),
        lines: [{ itemId: ids.Z, qty: '1', unitPrice: '50' }],
      })
    ).purchase;
    ids.PUR = (await ok(M, 'POST', `/api/purchases/${pur.id}/post`, {})).purchase.id;
    const po = (
      await ok(M, 'POST', '/api/purchase-orders', {
        vendorId: ids.V,
        orderDate: day(-15),
        expectedDeliveryDate: day(-1),
        lines: [{ itemId: ids.Z, qty: '10', unitPrice: '50' }],
      })
    ).order;
    await ok(M, 'POST', `/api/purchase-orders/${po.id}/send`, {});
    ids.PO = po.id;
    await ok(M, 'POST', '/api/purchase-orders', {
      vendorId: ids.V,
      orderDate: day(-15),
      expectedDeliveryDate: day(-1),
      lines: [{ itemId: ids.Z, qty: '1', unitPrice: '50' }],
    }); // draft: never overdue
  }
}, 180_000);
afterAll(async () => env?.close());

const sync = (t: TestTenant, opts?: { today?: string }) =>
  withTenant(env.db, t.id, (trx) => syncReminders(trx, t.id, opts));

async function openKeys(t: TestTenant): Promise<string[]> {
  const { rows } = await sql<{ dedupe_key: string }>`
    SELECT dedupe_key FROM notification WHERE tenant_id = ${t.id} AND resolved_at IS NULL ORDER BY dedupe_key`.execute(
    env.platform,
  );
  return rows.map((r) => r.dedupe_key);
}

describe('reports on the hand-computed fixture (tenant R)', () => {
  it('fast movers, last 30 days: net of returns, revenue, cost, per day, days of cover', async () => {
    const r = await ok(R, 'GET', `/api/reports/fast-movers?from=${day(-29)}&to=${today}`);
    expect(r.days).toBe(30);
    expect(
      r.rows.map((x: Record<string, unknown>) => [
        (x.item as { name: string }).name,
        x.qtySold,
        x.qtyReturned,
        x.netQty,
        x.revenue,
        x.cost,
        x.margin,
        x.perDay,
        x.onHand,
        x.daysOfCover,
      ]),
    ).toEqual([
      ['A Alpha', '40.000', '5.000', '35.000', '1750.00', '350.00', '1400.00', '1.167', '65.000', 56],
      ['B Bravo', '5.000', '0.000', '5.000', '500.00', '100.00', '400.00', '0.167', '75.000', 450],
      ['C Charlie', '4.000', '0.000', '4.000', '100.00', '20.00', '80.00', '0.133', '46.000', 345],
    ]);
  });

  it('ABC, last 90 days: classes by cumulative share before the item (80 / 95)', async () => {
    const r = await ok(R, 'GET', `/api/reports/abc?from=${day(-89)}&to=${today}`);
    expect(r.total).toBe('4650.00');
    expect(
      r.rows.map((x: Record<string, unknown>) => [
        (x.item as { name: string }).name,
        x.revenue,
        x.share,
        x.cumulative,
        x.class,
      ]),
    ).toEqual([
      ['B Bravo', '2500.00', '53.76', '53.76', 'A'],
      ['A Alpha', '1750.00', '37.63', '91.40', 'A'],
      ['D Delta', '300.00', '6.45', '97.85', 'B'],
      ['C Charlie', '100.00', '2.15', '100.00', 'C'],
    ]);
    expect(r.counts).toEqual({ A: 2, B: 1, C: 1 });
  });

  it('slow and dead stock: days since the later of last sale and oldest stock on hand', async () => {
    const r = await ok(R, 'GET', '/api/reports/slow-stock?slowDays=30&deadDays=90');
    expect(
      r.rows.map((x: Record<string, unknown>) => [
        (x.item as { name: string }).name,
        x.status,
        x.lastSaleDate,
        x.oldestStockDate,
        x.daysIdle,
        x.onHand,
        x.value,
      ]),
    ).toEqual([
      ['E Echo', 'dead', null, day(-200), 200, '10.000', '1000.00'],
      ['D Delta', 'slow', day(-60), day(-200), 60, '30.000', '240.00'],
    ]);
    expect(r.totals).toEqual({ slowValue: '240.00', deadValue: '1000.00' });
  });

  it('cost, margin and stock value only with reports.cost_margin; reports need reports.view', async () => {
    const viewer = await addUser(env, R, 'viewer'); // reports.view, no cost_margin
    const fm = await ok(
      R,
      'GET',
      `/api/reports/fast-movers?from=${day(-29)}&to=${today}`,
      undefined,
      viewer.token,
    );
    expect(fm.rows[0].cost).toBeUndefined();
    expect(fm.rows[0].margin).toBeUndefined();
    const slow = await ok(R, 'GET', '/api/reports/slow-stock', undefined, viewer.token);
    expect(slow.rows[0].value).toBeUndefined();
    expect(slow.totals).toBeUndefined();
    const sales = await addUser(env, R, 'sales');
    expect((await api(R, 'GET', '/api/reports/abc', undefined, sales.token)).statusCode).toBe(403);
  });

  it('a period of more than 366 days or "from" after "to" is refused', async () => {
    expect((await api(R, 'GET', `/api/reports/abc?from=${day(-400)}&to=${today}`)).statusCode).toBe(400);
    expect((await api(R, 'GET', `/api/reports/fast-movers?from=${today}&to=${day(-1)}`)).statusCode).toBe(
      400,
    );
  });
});

describe('reminders (tenant M)', () => {
  const expected = () =>
    [
      `cash_collection:${ids.S1}:overdue`,
      `cash_collection:${ids.S2}:soon`,
      `min_stock:${ids.P}:${ids.mMain}`,
      `out_of_stock:${ids.R}:${ids.mMain}`,
      `payable_due:${ids.PUR}:soon`,
      `po_overdue:${ids.PO}`,
    ].sort();

  it('fire once per condition: a second run creates nothing new', async () => {
    const first = await sync(M);
    expect(first.opened).toBe(6);
    expect(await openKeys(M)).toEqual(expected());
    const { rows: before } = await sql<{ id: string; created_at: Date }>`
      SELECT id, created_at FROM notification WHERE tenant_id = ${M.id} ORDER BY id`.execute(env.platform);
    const second = await sync(M);
    expect(second).toMatchObject({ opened: 0, resolved: 0, open: 6 });
    const { rows: after } = await sql<{ id: string; created_at: Date }>`
      SELECT id, created_at FROM notification WHERE tenant_id = ${M.id} ORDER BY id`.execute(env.platform);
    expect(after).toEqual(before);
  });

  it('severity and text', async () => {
    const { rows } = await sql<{ dedupe_key: string; severity: string; title: string; entity_type: string }>`
      SELECT dedupe_key, severity, title, entity_type FROM notification
      WHERE tenant_id = ${M.id} AND resolved_at IS NULL`.execute(env.platform);
    const by = Object.fromEntries(rows.map((r) => [r.dedupe_key, r]));
    expect(by[`cash_collection:${ids.S1}:overdue`]).toMatchObject({
      severity: 'warning',
      entity_type: 'sale',
    });
    expect(by[`cash_collection:${ids.S1}:overdue`]!.title).toContain('Kebede Hardware');
    expect(by[`cash_collection:${ids.S2}:soon`]).toMatchObject({ severity: 'info', entity_type: 'sale' });
    expect(by[`out_of_stock:${ids.R}:${ids.mMain}`]).toMatchObject({
      severity: 'critical',
      entity_type: 'item',
    });
    expect(by[`out_of_stock:${ids.R}:${ids.mMain}`]!.title).toContain('R Romeo');
    expect(by[`min_stock:${ids.P}:${ids.mMain}`]).toMatchObject({ severity: 'warning', entity_type: 'item' });
    expect(by[`po_overdue:${ids.PO}`]).toMatchObject({ severity: 'warning', entity_type: 'purchase_order' });
    expect(by[`payable_due:${ids.PUR}:soon`]).toMatchObject({ severity: 'info', entity_type: 'purchase' });
  });

  it('roles see only their kinds; read state is per user', async () => {
    const list = async (s: Session) =>
      ((await ok(M, 'GET', '/api/notifications', undefined, s.token)).notifications as { kind: string }[])
        .map((n) => n.kind)
        .sort();
    expect(await list(M.admin)).toEqual([
      'cash_collection',
      'cash_collection',
      'min_stock',
      'out_of_stock',
      'payable_due',
      'po_overdue',
    ]);
    expect(await list(seller)).toEqual(['cash_collection', 'cash_collection', 'min_stock', 'out_of_stock']);
    expect(await list(keeper)).toEqual(['min_stock', 'out_of_stock', 'po_overdue']);

    const unread = async (s: Session) =>
      (await ok(M, 'GET', '/api/notifications/count', undefined, s.token)).unread;
    expect(await unread(M.admin)).toBe(6);
    const first = (await ok(M, 'GET', '/api/notifications', undefined, M.admin.token)).notifications[0];
    expect(first.read).toBe(false);
    await ok(M, 'POST', `/api/notifications/${first.id}/read`, {});
    expect(await unread(M.admin)).toBe(5);
    expect(await unread(seller)).toBe(4);
    await ok(M, 'POST', '/api/notifications/read-all', {}, keeper.token);
    expect(await unread(keeper)).toBe(0);
    expect(await unread(seller)).toBe(4);
    // a kind the user may not see cannot be marked read either (404, like a missing id)
    const po = (
      (await ok(M, 'GET', '/api/notifications', undefined, M.admin.token)).notifications as {
        id: string;
        kind: string;
      }[]
    ).find((n) => n.kind === 'po_overdue')!;
    expect((await api(M, 'POST', `/api/notifications/${po.id}/read`, {}, seller.token)).statusCode).toBe(404);
  });

  it('clears when resolved: payment, restock, back above minimum', async () => {
    await ok(M, 'POST', '/api/payments', {
      direction: 'in',
      partyId: ids.K,
      date: today,
      amount: '200',
      method: 'cash',
      allocations: [{ docId: ids.S1, amount: '200' }],
    });
    const a = (
      await ok(M, 'POST', '/api/adjustments', {
        storeId: ids.mMain,
        adjustmentDate: today,
        reason: 'count',
        lines: [
          { itemId: ids.R, qtyDelta: '5', unitCost: '10' },
          { itemId: ids.P, qtyDelta: '20', unitCost: '10' },
        ],
      })
    ).adjustment;
    await ok(M, 'POST', `/api/adjustments/${a.id}/post`, {});
    const r = await sync(M);
    expect(r).toMatchObject({ opened: 0, resolved: 3, open: 3 });
    expect(await openKeys(M)).toEqual(
      [`cash_collection:${ids.S2}:soon`, `payable_due:${ids.PUR}:soon`, `po_overdue:${ids.PO}`].sort(),
    );
    expect((await ok(M, 'GET', '/api/notifications/count')).unread).toBe(3);
  });

  it('the same condition coming back opens a new episode', async () => {
    const a = (
      await ok(M, 'POST', '/api/adjustments', {
        storeId: ids.mMain,
        adjustmentDate: today,
        reason: 'loss',
        lines: [{ itemId: ids.P, qtyDelta: '-15' }],
      })
    ).adjustment;
    await ok(M, 'POST', `/api/adjustments/${a.id}/post`, {});
    expect((await sync(M)).opened).toBe(1);
    const { rows } = await sql<{ open: boolean }>`
      SELECT resolved_at IS NULL AS open FROM notification
      WHERE tenant_id = ${M.id} AND dedupe_key = ${`min_stock:${ids.P}:${ids.mMain}`} ORDER BY created_at`.execute(
      env.platform,
    );
    expect(rows.map((r) => r.open)).toEqual([false, true]);
  });

  it('due soon turns overdue as days pass (the soon episode closes, an overdue one opens)', async () => {
    const r = await sync(M, { today: day(3) });
    expect(await openKeys(M)).toContain(`cash_collection:${ids.S2}:overdue`);
    expect(await openKeys(M)).not.toContain(`cash_collection:${ids.S2}:soon`);
    expect(await openKeys(M)).toContain(`payable_due:${ids.PUR}:overdue`);
    expect(r.opened).toBe(2);
    await sync(M); // back to the real date for the next tests
  });

  it('Settings -> Reminders: turning a rule off closes its reminders; days before due is used', async () => {
    const s = await ok(M, 'GET', '/api/settings/reminders');
    expect(s.rules.map((x: { kind: string }) => x.kind)).toEqual([
      'cash_collection',
      'payable_due',
      'min_stock',
      'out_of_stock',
      'po_overdue',
    ]);
    await ok(M, 'PATCH', '/api/settings/reminders', {
      rules: [
        { kind: 'po_overdue', isActive: false },
        { kind: 'cash_collection', daysBeforeDue: 12 },
      ],
    });
    await sync(M);
    const keys = await openKeys(M);
    expect(keys).not.toContain(`po_overdue:${ids.PO}`);
    expect(keys).toContain(`cash_collection:${ids.S3}:soon`); // due in 10 days, now inside 12
    expect((await api(M, 'PATCH', '/api/settings/reminders', { rules: [] }, seller.token)).statusCode).toBe(
      403,
    );
    expect(
      (
        await api(M, 'PATCH', '/api/settings/reminders', {
          rules: [{ kind: 'trial_ending', isActive: false }],
        })
      ).statusCode,
    ).toBe(400);
    const { rows } = await sql<{ action: string }>`
      SELECT action FROM audit_log WHERE tenant_id = ${M.id} AND action = 'settings.reminders_update'`.execute(
      env.platform,
    );
    expect(rows).toHaveLength(1);
  });

  it('in-app off hides a kind from the list but keeps it for the email digest', async () => {
    await ok(M, 'PATCH', '/api/settings/reminders', { rules: [{ kind: 'min_stock', inApp: false }] });
    const kinds = ((await ok(M, 'GET', '/api/notifications')).notifications as { kind: string }[]).map(
      (n) => n.kind,
    );
    expect(kinds).not.toContain('min_stock');
    await ok(M, 'PATCH', '/api/settings/reminders', { rules: [{ kind: 'min_stock', inApp: true }] });
  });
});

describe('daily email digest (D-138)', () => {
  // The tenant's timezone is Africa/Addis_Ababa (UTC+3): 03:00 UTC = 06:00 local, 05:00 UTC = 08:00 local.
  const at = (date: string, utcHour: number) =>
    new Date(`${date}T${String(utcHour).padStart(2, '0')}:00:00Z`);
  const digest = (now: Date) => sendDigests(env.db, M.id, env.mailer, env.config, { now });

  it('not before 07:00 local; then once per user per day, listing only what the user may see', async () => {
    const before = env.mailer.sent.length;
    expect((await digest(at(today, 3))).sent).toBe(0);
    const r = await digest(at(today, 5));
    expect(r.sent).toBe(3); // admin, seller, keeper
    const mails = env.mailer.sent.slice(before);
    const toSeller = mails.find((m) => m.to === seller.email)!;
    expect(toSeller.subject).toMatch(/reminder/i);
    expect(toSeller.text).toContain('Kebede Hardware');
    expect(toSeller.text).not.toContain('Addis Supplies'); // payables need vendors.view
    expect(toSeller.text).toContain(`http://ezitrd.test/notifications`); // one address for every business (D-152)
    expect((await digest(at(today, 9))).sent).toBe(0);
    expect((await digest(at(day(1), 5))).sent).toBe(3);
  });

  it('email off for every rule: no digest', async () => {
    await ok(M, 'PATCH', '/api/settings/reminders', {
      rules: ['cash_collection', 'payable_due', 'min_stock', 'out_of_stock', 'po_overdue'].map((kind) => ({
        kind,
        email: false,
      })),
    });
    expect((await digest(at(day(2), 5))).sent).toBe(0);
  });
});

describe('dashboard widgets by permission', () => {
  it('admin sees every widget; amounts agree with the reports', async () => {
    const d = await ok(M, 'GET', '/api/dashboard');
    const rec = await ok(M, 'GET', '/api/receivables');
    expect(d.cashToCollect.total).toBe(rec.totals.total);
    expect(d.cashToCollect.overdue).toBe(rec.totals.overdue);
    expect(d.payablesDue.total).toBe('50.00');
    expect(d.stockAlerts.outOfStock).toBe(0);
    expect(d.stockAlerts.belowMinimum).toBe(1);
    expect(d.stockAlerts.rows[0]).toMatchObject({
      item: { name: 'P Papa' },
      onHand: '25.000',
      minQty: '30.000',
    });
    expect(d.deliveries.rows).toHaveLength(1);
    expect(d.deliveries.rows[0]).toMatchObject({ ordered: '10.000', received: '0.000', overdue: true });
    expect(d.fastMovers.rows[0]).toMatchObject({ item: { name: 'Q Quebec' } });
    expect(d.sales).toBeDefined();
    expect(d.grossMargin).toBeDefined();
    expect(d.stockValue).toBeDefined();
  });

  it('sales preset: cash to collect + sales + stock alerts, no payables, deliveries, reports or cost', async () => {
    const d = await ok(M, 'GET', '/api/dashboard', undefined, seller.token);
    expect(Object.keys(d).sort()).toEqual(['cashToCollect', 'sales', 'stockAlerts']);
    expect(d.sales.bySeller).toBeUndefined(); // ranking people needs reports.view (D-146)
  });

  it('storekeeper preset: stock alerts + deliveries only', async () => {
    const d = await ok(M, 'GET', '/api/dashboard', undefined, keeper.token);
    expect(Object.keys(d).sort()).toEqual(['deliveries', 'stockAlerts']);
  });
});

// D-146: sales over a chosen period vs the period just before it. Tenant R sales (no tax, one store, one
// customer, all by the admin): day -5 2,000.00; day -10 600.00; day -40 2,000.00; day -60 300.00.
describe('dashboard sales period (D-146)', () => {
  it('30 days (default): total, previous period, change, biggest sale, buckets, shares', async () => {
    const d = await ok(R, 'GET', '/api/dashboard');
    const s = d.sales;
    expect(s.days).toBe(30);
    expect(s.from).toBe(day(-29));
    expect(s.to).toBe(today);
    expect(s.previous).toEqual({ from: day(-59), to: day(-30), total: '2000.00', count: 1 });
    expect(s.total).toBe('2600.00');
    expect(s.count).toBe(2);
    expect(s.changePct).toBe('30.0');
    expect(s.biggestSale).toMatchObject({ total: '2000.00', customer: 'Walk-in buyer', date: day(-5) });
    expect(s.buckets).toHaveLength(30);
    expect(s.buckets[0]).toEqual({ from: day(-29), to: day(-29), total: '0.00', count: 0 });
    expect(s.buckets.find((b: { from: string }) => b.from === day(-5))).toMatchObject({ total: '2000.00' });
    expect(s.byStore).toEqual([expect.objectContaining({ total: '2600.00', pct: '100.0' })]);
    expect(s.topCustomers).toEqual([
      expect.objectContaining({ name: 'Walk-in buyer', total: '2600.00', count: 2, pct: '100.0' }),
    ]);
    expect(s.bySeller).toEqual([expect.objectContaining({ total: '2600.00', count: 2, pct: '100.0' })]);
    // gross margin follows the same period, before returns (like the sales figure): A 40 x 10 + B 5 x 20 +
    // C 4 x 5 = 520 cost on 2,600
    expect(d.grossMargin).toMatchObject({
      revenue: '2600.00',
      cost: '520.00',
      margin: '2080.00',
      pct: '80.0',
    });
  });

  it('13 weeks: 13 buckets of 7 days; no sales before -> no change figure', async () => {
    const s = (await ok(R, 'GET', '/api/dashboard?days=91')).sales;
    expect(s.from).toBe(day(-90));
    expect(s.total).toBe('4900.00');
    expect(s.previous.total).toBe('0.00');
    expect(s.changePct).toBeNull();
    expect(s.buckets).toHaveLength(13);
    expect(s.buckets[0]).toMatchObject({ from: day(-90), to: day(-84) });
    expect(s.buckets[12]).toMatchObject({ from: day(-6), to: today, total: '2000.00' });
    const sum = s.buckets.reduce((t: number, b: { total: string }) => t + Number(b.total) * 100, 0);
    expect(sum).toBe(490000);
  });

  it('52 weeks: 13 buckets of 28 days; any other period is refused', async () => {
    const s = (await ok(R, 'GET', '/api/dashboard?days=364')).sales;
    expect(s.buckets).toHaveLength(13);
    expect(s.buckets[12]).toMatchObject({ from: day(-27), to: today });
    expect((await api(R, 'GET', '/api/dashboard?days=45')).statusCode).toBe(400);
  });

  it('tenant M sees only its own sales in every list', async () => {
    const s = (await ok(M, 'GET', '/api/dashboard')).sales;
    expect(s.topCustomers.map((c: { name: string }) => c.name)).toEqual(['Kebede Hardware']);
    expect(s.total).toBe('400.00');
  });
});

describe('scheduled job: every tenant, each on its own', () => {
  it('runJobsOnce processes all tenants; notifications only reference their own tenant rows', async () => {
    const summary = await runJobsOnce(
      { db: env.db, platform: env.platform, mailer: env.mailer, config: env.config },
      { now: new Date(`${today}T02:00:00Z`) },
    );
    expect(summary.failed).toEqual([]);
    expect(summary.tenants).toBeGreaterThanOrEqual(2);
    // R now has its own out-of-stock reminder for F, and nothing from M
    const { rows: r } = await sql<{ dedupe_key: string }>`
      SELECT dedupe_key FROM notification WHERE tenant_id = ${R.id} AND resolved_at IS NULL`.execute(
      env.platform,
    );
    expect(r.map((x) => x.dedupe_key)).toEqual([`out_of_stock:${ids.F}:${ids.rMain}`]);
    // every entity a notification points at belongs to the notification's tenant
    const { rows: leaks } = await sql<{ id: string }>`
      SELECT n.id FROM notification n
      WHERE n.entity_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM sale s WHERE s.tenant_id = n.tenant_id AND s.id = n.entity_id
        UNION ALL SELECT 1 FROM purchase p WHERE p.tenant_id = n.tenant_id AND p.id = n.entity_id
        UNION ALL SELECT 1 FROM purchase_order o WHERE o.tenant_id = n.tenant_id AND o.id = n.entity_id
        UNION ALL SELECT 1 FROM item i WHERE i.tenant_id = n.tenant_id AND i.id = n.entity_id)`.execute(
      env.platform,
    );
    expect(leaks).toEqual([]);
  });

  it('purges idempotency keys older than 24 hours', async () => {
    await sql`INSERT INTO idempotency_key (tenant_id, user_id, key, method, path, request_hash, status_code, response_body, created_at)
      VALUES (${M.id}, ${M.admin.userId}, 'old-key-123456', 'POST', '/api/x', 'x', 200, '{}', now() - interval '25 hours')`.execute(
      env.platform,
    );
    const summary = await runJobsOnce({
      db: env.db,
      platform: env.platform,
      mailer: env.mailer,
      config: env.config,
    });
    expect(summary.purgedKeys).toBeGreaterThanOrEqual(1);
    const { rows } = await sql`SELECT 1 FROM idempotency_key WHERE key = 'old-key-123456'`.execute(
      env.platform,
    );
    expect(rows).toHaveLength(0);
  });
});
