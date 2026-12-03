// API-level cross-tenant suite (docs/05 §8). Tests are GENERATED from ALL_ROUTES, so a new route is covered
// automatically, and the guards at the bottom fail if a route is added that the generators cannot cover.
import { sql, withTenant } from '@ezitrd/db';
import { PRESET_ROLE_CODES, PRESET_ROLE_PERMISSIONS, type PresetRoleCode } from '@ezitrd/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_ROUTES } from '../src/routes/index';
import { unzipFiles } from '../src/services/zip';
import { syncReminders } from '../src/insight/reminders';
import type { RouteDef } from '../src/http/route';
import { signAccessToken } from '../src/auth/crypto';
import { signSupportToken } from '../src/auth/support-token';
import {
  addUser,
  call,
  login,
  newTenant,
  PASSWORD,
  startTestApp,
  type Session,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let A: TestTenant;
let B: TestTenant;
let bRoleId: string;
const usersByRole = {} as Record<PresetRoleCode, Session>;

const userRoutes = ALL_ROUTES.filter((r) => r.auth === 'user');
const label = (r: RouteDef) => `${r.method} ${r.url}`;

/** Fill :id with a value; everything else in the URL is static in Phase 1. */
const RANDOM_ID = '00000000-0000-4000-8000-00000000abcd';
/** Routes that need query parameters get valid ones, so the id check (not validation) decides the answer. */
const SAMPLE_QUERY: Record<string, string> = {
  '/api/customers/:id/statement': '?from=2026-01-01&to=2026-12-31',
  '/api/vendors/:id/statement': '?from=2026-01-01&to=2026-12-31',
  '/api/customers/:id/prices': `?itemIds=${RANDOM_ID}`,
  '/api/reports/tax': '?from=2026-01-01&to=2026-12-31',
};
const urlWith = (r: RouteDef, id: string) => r.url.replace(':id', id) + (SAMPLE_QUERY[r.url] ?? '');

/** A body that passes validation where possible, so "allowed" requests reach the handler. */
function sampleBody(r: RouteDef): unknown {
  if (r.method === 'GET' || r.method === 'DELETE') return undefined;
  if (r.url === '/api/users/:id') return { fullName: 'Probe' };
  if (r.url === '/api/settings/branding') return { companyName: undefined };
  if (r.url === '/api/categories/:id/attributes') return { name: 'Probe', dataType: 'text' };
  if (r.url === '/api/transfers/:id/receive') return { receivedDate: '2026-01-01' };
  if (r.url === '/api/payments/:id/void') return { reason: 'Probe' };
  if (r.url === '/api/payments/:id/allocate') return { allocations: [{ docId: RANDOM_ID, amount: '1' }] };
  if (
    r.url.endsWith('/:id/cancel') &&
    r.url !== '/api/purchase-orders/:id/cancel' &&
    r.url !== '/api/transfers/:id/cancel'
  )
    return { reason: 'Probe' };
  return {};
}

/** Every tenant table a Phase 1-2 route can read or write (snapshots and list-leak checks use them). */
const TENANT_TABLES = [
  'app_user',
  'role',
  'role_permission',
  'store',
  'unit_of_measure',
  'category',
  'attribute_definition',
  'item',
  'item_attribute_value',
  'item_uom_conversion',
  'item_store_reorder',
  'customer_group',
  'customer_group_price',
  'vendor',
  'customer',
  'tax_rate',
  // Phase 3
  'purchase_order',
  'purchase_order_line',
  'purchase',
  'purchase_line',
  'purchase_additional_cost',
  'purchase_additional_cost_line',
  'transfer',
  'transfer_line',
  'transfer_line_batch',
  'stock_adjustment',
  'adjustment_line',
  'purchase_return',
  'purchase_return_line',
  'batch',
  'stock_balance',
  'stock_movement',
  'payment',
  'payment_allocation',
  'idempotency_key',
  // Phase 4
  'sale',
  'sale_line',
  'sale_line_batch',
  'sales_return',
  'sales_return_line',
  'sales_return_line_batch',
  'document_tax_line',
  // Phase 5
  'notification',
  'notification_read',
  'notification_digest',
  'reminder_rule',
] as const;
const NO_ID_COLUMN = [
  'role_permission',
  'item_attribute_value',
  'item_uom_conversion',
  'item_store_reorder',
  'customer_group_price',
  'stock_balance',
  'notification_read',
  'notification_digest',
];
const ID_TABLES = TENANT_TABLES.filter((t) => !NO_ID_COLUMN.includes(t));

async function bIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const t of ID_TABLES) {
    const { rows } = await sql<{
      id: string;
    }>`SELECT id FROM ${sql.table(t)} WHERE tenant_id = ${B.id}`.execute(env.platform);
    for (const r of rows) ids.add(r.id);
  }
  return ids;
}

/** One existing row id of tenant B in the given table. */
async function foreignIdOf(table: string): Promise<string> {
  const { rows } = await sql<{
    id: string;
  }>`SELECT id FROM ${sql.table(table)} WHERE tenant_id = ${B.id} ORDER BY id LIMIT 1`.execute(env.platform);
  if (!rows[0]) throw new Error(`tenant B has no ${table} row to test with`);
  return rows[0].id;
}

async function multipartPng(png: Buffer) {
  const boundary = '----ezitrdtest';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    png,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/** Snapshot of everything tenant B owns that Phase 1-2 routes could touch. */
async function snapshotB() {
  const out: Record<string, unknown> = {};
  for (const t of TENANT_TABLES) {
    const { rows } = await sql<
      Record<string, unknown>
    >`SELECT * FROM ${sql.table(t)} WHERE tenant_id = ${B.id}`.execute(env.platform);
    out[t] = rows.map((r) => JSON.stringify(r)).sort();
  }
  out.tokens = (
    await sql`SELECT id, used_at FROM auth_token WHERE tenant_id = ${B.id} ORDER BY id`.execute(env.platform)
  ).rows;
  out.tenant = (await sql`SELECT * FROM tenant WHERE id = ${B.id}`.execute(env.platform)).rows;
  out.audit = (
    await sql`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = ${B.id}`.execute(env.platform)
  ).rows;
  return JSON.stringify(out);
}

type Refs = Record<
  | 'category'
  | 'attribute'
  | 'item'
  | 'group'
  | 'tax'
  | 'unit'
  | 'store'
  | 'store2'
  | 'user'
  | 'vendor'
  | 'order'
  | 'orderLine'
  | 'purchase'
  | 'purchaseLine'
  | 'batch'
  | 'transfer'
  | 'adjustment'
  | 'purchaseReturn'
  | 'customer'
  | 'sale'
  | 'saleLine'
  | 'salesReturn'
  | 'payment',
  string
>;
/** Catalog data in tenant B, named like tenant A's so that searches overlap on purpose. */
let bRefs: Refs;
let aRefs: Refs;
async function seedCatalog(t: TestTenant): Promise<Refs> {
  const post = async (url: string, body: unknown) => {
    const res = await call(env.app, { method: 'POST', url, host: t.host, token: t.admin.token, body });
    if (res.statusCode !== 201) throw new Error(`${url}: ${res.statusCode} ${res.body}`);
    return res.json();
  };
  await call(env.app, {
    method: 'PATCH',
    url: '/api/settings/tax',
    host: t.host,
    token: t.admin.token,
    body: { taxEnabled: true },
  });
  const units = (await call(env.app, { url: '/api/units', host: t.host, token: t.admin.token })).json().units;
  const stores = (await call(env.app, { url: '/api/stores', host: t.host, token: t.admin.token })).json()
    .stores;
  const cat = (await post('/api/categories', { name: 'Electronics' })).category;
  const attr = (await post(`/api/categories/${cat.id}/attributes`, { name: 'Brand', dataType: 'text' }))
    .attribute;
  const group = (await post('/api/customer-groups', { name: 'Wholesale' })).group;
  const tax = (await post('/api/tax-rates', { kind: 'vat', name: 'VAT', ratePct: '1' })).rate;
  const item = (
    await post('/api/items', {
      sku: 'OLED-61',
      name: 'OLED screen 6.1 in',
      categoryId: cat.id,
      baseUomId: units[0].id,
      attributes: { [attr.id]: 'Samsung' },
      reorder: [{ storeId: stores[0].id, minQty: '40' }],
      groupPrices: [{ groupId: group.id, price: '1890' }],
      conversions: [{ uomId: units[1].id, factor: '12' }],
      taxRateId: tax.id,
    })
  ).item;
  const vendor = (await post('/api/vendors', { name: 'Shenzhen Parts Ltd' })).vendor;
  const customer = (
    await post('/api/customers', { name: 'Kebede Hardware', groupId: group.id, creditLimit: '100000' })
  ).customer;

  // Phase 3 documents: a sent PO, a posted purchase from it (so a batch, balance and movement exist),
  // and one draft of each other document.
  const { rows } = await sql<{ today: string }>`
    SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM tenant WHERE id = ${t.id}`.execute(
    env.platform,
  );
  const today = rows[0]!.today;
  const store2 = (await post('/api/stores', { code: 'BR2', name: 'Branch two' })).store;
  const order = (
    await post('/api/purchase-orders', {
      vendorId: vendor.id,
      orderDate: today,
      lines: [{ itemId: item.id, qty: '100', unitPrice: '1000' }],
    })
  ).order;
  await call(env.app, {
    method: 'POST',
    url: `/api/purchase-orders/${order.id}/send`,
    host: t.host,
    token: t.admin.token,
  });
  const draftP = (
    await post('/api/purchases', {
      vendorId: vendor.id,
      storeId: stores[0].id,
      purchaseDate: today,
      orderId: order.id,
      lines: [{ itemId: item.id, qty: '50', unitPrice: '1000', orderLineId: order.lines[0].id }],
      costs: [{ kind: 'freight', amount: '500', method: 'manual', manualAmounts: ['500'] }],
    })
  ).purchase;
  const postRes = await call(env.app, {
    method: 'POST',
    url: `/api/purchases/${draftP.id}/post`,
    host: t.host,
    token: t.admin.token,
    body: { payment: { amount: '1000', method: 'cash' } },
  });
  if (postRes.statusCode !== 200) throw new Error(`post purchase: ${postRes.body}`);
  const purchase = postRes.json().purchase;
  const transfer = (
    await post('/api/transfers', {
      fromStoreId: stores[0].id,
      toStoreId: store2.id,
      transferDate: today,
      lines: [{ itemId: item.id, qty: '1' }],
    })
  ).transfer;
  const adjustment = (
    await post('/api/adjustments', {
      storeId: stores[0].id,
      adjustmentDate: today,
      reason: 'count',
      lines: [{ itemId: item.id, qtyDelta: '-1' }],
    })
  ).adjustment;
  const purchaseReturn = (
    await post('/api/purchase-returns', {
      vendorId: vendor.id,
      storeId: stores[0].id,
      returnDate: today,
      purchaseId: purchase.id,
      lines: [{ itemId: item.id, qty: '1', purchaseLineId: purchase.lines[0].id }],
    })
  ).purchaseReturn;
  // Phase 4: a posted credit sale (with VAT), a posted return of it, a draft return, a payment on account.
  const run = async (url: string, body?: unknown) => {
    const res = await call(env.app, { method: 'POST', url, host: t.host, token: t.admin.token, body });
    if (res.statusCode !== 200) throw new Error(`${url}: ${res.statusCode} ${res.body}`);
    return res.json();
  };
  const draftSale = (
    await post('/api/sales', {
      customerId: customer.id,
      storeId: stores[0].id,
      saleDate: today,
      paymentType: 'credit',
      lines: [{ itemId: item.id, qty: '3' }],
    })
  ).sale;
  const sale = (await run(`/api/sales/${draftSale.id}/post`, {})).sale;
  const ret = (
    await post('/api/sales-returns', {
      saleId: sale.id,
      returnDate: today,
      lines: [{ saleLineId: sale.lines[0].id, qty: '1' }],
    })
  ).salesReturn;
  await run(`/api/sales-returns/${ret.id}/post`);
  const salesReturn = (
    await post('/api/sales-returns', {
      saleId: sale.id,
      returnDate: today,
      lines: [{ saleLineId: sale.lines[0].id, qty: '1', restock: false }],
    })
  ).salesReturn;
  const payment = (
    await post('/api/payments', {
      direction: 'in',
      partyId: customer.id,
      date: today,
      amount: '500',
      method: 'cash',
      allocations: [{ docId: sale.id, amount: '100' }],
    })
  ).payment;
  return {
    customer: customer.id,
    sale: sale.id,
    saleLine: sale.lines[0].id,
    salesReturn: salesReturn.id,
    payment: payment.id,
    store2: store2.id,
    vendor: vendor.id,
    order: order.id,
    orderLine: order.lines[0].id,
    purchase: purchase.id,
    purchaseLine: purchase.lines[0].id,
    batch: purchase.lines[0].batch.id,
    transfer: transfer.id,
    adjustment: adjustment.id,
    purchaseReturn: purchaseReturn.id,
    category: cat.id,
    attribute: attr.id,
    item: item.id,
    group: group.id,
    tax: tax.id,
    unit: units[0].id,
    store: stores[0].id,
    user: t.admin.userId,
  };
}

beforeAll(async () => {
  env = await startTestApp();
  // Overlapping data on purpose: same admin email in both tenants.
  A = await newTenant(env, { adminEmail: 'owner@example.com' });
  B = await newTenant(env, { adminEmail: 'owner@example.com' });
  bRoleId = (
    await env.platform
      .selectFrom('role')
      .select('id')
      .where('tenant_id', '=', B.id)
      .where('code', '=', 'viewer')
      .executeTakeFirstOrThrow()
  ).id;
  for (const code of PRESET_ROLE_CODES)
    usersByRole[code] = code === 'admin' ? A.admin : await addUser(env, A, code);
  aRefs = await seedCatalog(A);
  bRefs = await seedCatalog(B);
  // Phase 5: both tenants have reminders, and B has at least one notification row for the id tests.
  for (const t of [A, B]) await withTenant(env.db, t.id, (trx) => syncReminders(trx, t.id));
  await sql`INSERT INTO notification (tenant_id, kind, severity, title, dedupe_key)
            VALUES (${B.id}, 'out_of_stock', 'critical', 'Probe B', 'probe-b')`.execute(env.platform);
}, 120_000);
afterAll(async () => env?.close());

// D-152: one address for every business. The tenant of a signed-in request is the one the server signed into the
// access token; the host and every header the client controls change nothing.
describe('§8.5 the tenant comes only from the signed token: host and headers never reach tenant B', () => {
  // A throwaway tenant C acts here, so the routes' side effects (sample bodies) never touch A's fixtures.
  let C: TestTenant;
  beforeAll(async () => {
    C = await newTenant(env);
  });

  it.each(userRoutes.map((r) => [label(r), r] as const))('%s', async (_l, r) => {
    const before = await snapshotB();
    const res = await call(env.app, {
      method: r.method,
      url: urlWith(r, RANDOM_ID),
      host: B.host,
      token: C.admin.token,
      headers: { 'x-forwarded-host': B.host, 'x-tenant-id': B.id },
      body: sampleBody(r),
    });
    expect(res.statusCode).not.toBe(500);
    expect(await snapshotB()).toBe(before);
  });

  it('a token naming tenant B but signed with another secret -> 401', async () => {
    const forged = await signAccessToken(
      {
        ...env.config,
        jwtSecret: new TextEncoder().encode('not-the-server-secret-but-long-enough-0123456789'),
      },
      { sub: B.admin.userId, tid: B.id, rid: bRoleId, ver: 0, sid: RANDOM_ID },
    );
    const res = await call(env.app, { url: '/api/me', host: B.host, token: forged });
    expect(res.statusCode).toBe(401);
  });

  it("a correctly signed token naming tenant B with A's user -> 401 (the user is not B's)", async () => {
    const mixed = await signAccessToken(env.config, {
      sub: A.admin.userId,
      tid: B.id,
      rid: bRoleId,
      ver: 0,
      sid: RANDOM_ID,
    });
    const before = await snapshotB();
    const res = await call(env.app, { url: '/api/me', token: mixed });
    expect(res.statusCode).toBe(401);
    expect(await snapshotB()).toBe(before);
  });
});

describe('§8.3 tenant B ids used by tenant A Admin -> 404 and no side effects', () => {
  const idRoutes = userRoutes.filter((r) => r.idOf);
  it('there are id routes to test', () => expect(idRoutes.length).toBeGreaterThan(0));

  it.each(idRoutes.map((r) => [label(r), r] as const))('%s', async (_l, r) => {
    const foreignId = r.idOf === 'role' ? bRoleId : await foreignIdOf(r.idOf!);
    const before = await snapshotB();
    const res = await call(env.app, {
      method: r.method,
      url: urlWith(r, foreignId),
      host: A.host,
      token: A.admin.token,
      body: sampleBody(r),
    });
    expect(res.statusCode).toBe(404);
    expect(await snapshotB()).toBe(before);
    // ...and it is indistinguishable from an id that exists nowhere
    const ghost = await call(env.app, {
      method: r.method,
      url: urlWith(r, RANDOM_ID),
      host: A.host,
      token: A.admin.token,
      body: sampleBody(r),
    });
    expect(res.body).toBe(ghost.body);
  });

  it('referencing B role id when creating a user in A is refused', async () => {
    const before = await snapshotB();
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/users',
      host: A.host,
      token: A.admin.token,
      body: { email: 'x-ref@example.com', fullName: 'X', roleId: bRoleId },
    });
    expect(res.statusCode).toBe(400);
    expect(await snapshotB()).toBe(before);
  });
});

describe('§8.4 list endpoints never include tenant B data', () => {
  const lists = userRoutes.filter((r) => r.method === 'GET' && !r.url.includes(':'));
  it.each(lists.map((r) => [label(r), r] as const))(
    '%s (also with search and inactive rows)',
    async (_l, r) => {
      const ids = await bIds();
      expect(ids.size).toBeGreaterThan(10);
      for (const qs of ['', '?includeInactive=true&limit=500', '?q=o&includeInactive=true', '?q=OLED']) {
        const body = (await call(env.app, { url: r.url + qs, host: A.host, token: A.admin.token })).body;
        for (const id of ids) expect(body, `${r.url}${qs} leaked ${id}`).not.toContain(id);
      }
    },
  );

  it('item list filtered by a tenant B category returns nothing', async () => {
    const res = await call(env.app, {
      url: `/api/items?categoryId=${bRefs.category}`,
      host: A.host,
      token: A.admin.token,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [], total: 0 });
  });

  it('stock views filtered by tenant B item / store / batch return nothing', async () => {
    for (const url of [
      `/api/stock/on-hand?storeId=${bRefs.store}&includeZero=true`,
      `/api/stock/on-hand?itemIds=${bRefs.item}&includeZero=true`,
      `/api/stock/batches?itemId=${bRefs.item}`,
      `/api/stock/movements?itemId=${bRefs.item}`,
      `/api/stock/movements?storeId=${bRefs.store}`,
      `/api/stock/movements?batchId=${bRefs.batch}`,
    ]) {
      const res = await call(env.app, { url, host: A.host, token: A.admin.token });
      expect(res.statusCode, url).toBe(200);
      const body = res.json();
      expect(body.rows ?? body.batches ?? body.movements, url).toEqual([]);
    }
  });

  it('valuation and in-transit value count only tenant A stock', async () => {
    const res = await call(env.app, { url: '/api/stock/valuation', host: A.host, token: A.admin.token });
    const { rows } = await sql<{ v: string }>`
      SELECT coalesce(sum(sb.qty_on_hand * b.unit_cost), 0)::numeric(18,2)::text AS v
      FROM stock_balance sb JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
      WHERE sb.tenant_id = ${A.id}`.execute(env.platform);
    expect(res.json().onHand).toBe(rows[0]!.v);
  });

  it('reports filtered by a tenant B store return nothing', async () => {
    for (const url of [
      `/api/reports/fast-movers?storeId=${bRefs.store}`,
      `/api/reports/abc?storeId=${bRefs.store}`,
      `/api/reports/slow-stock?storeId=${bRefs.store}&slowDays=1&deadDays=2`,
    ]) {
      const res = await call(env.app, { url, host: A.host, token: A.admin.token });
      expect(res.statusCode, url).toBe(200);
      expect(res.json().rows, url).toEqual([]);
    }
  });

  it('§8.9 reminder generation for A writes only under A; A never lists B notifications', async () => {
    const before = await snapshotB();
    await withTenant(env.db, A.id, (trx) => syncReminders(trx, A.id, { today: '2099-01-01' }));
    expect(await snapshotB()).toBe(before);
    const { rows } = await sql<{ id: string }>`SELECT id FROM notification WHERE tenant_id = ${B.id}`.execute(
      env.platform,
    );
    const list = (await call(env.app, { url: '/api/notifications', host: A.host, token: A.admin.token }))
      .body;
    for (const r of rows) expect(list).not.toContain(r.id);
    await withTenant(env.db, A.id, (trx) => syncReminders(trx, A.id)); // back to today
  });

  it('the same Idempotency-Key in tenant B never replays a tenant A response', async () => {
    const key = { 'idempotency-key': 'shared-key-across-tenants' };
    const body = { name: 'Idem probe' };
    const a = await call(env.app, {
      method: 'POST',
      url: '/api/vendors',
      host: A.host,
      token: A.admin.token,
      body,
      headers: key,
    });
    const b = await call(env.app, {
      method: 'POST',
      url: '/api/vendors',
      host: B.host,
      token: B.admin.token,
      body,
      headers: key,
    });
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(b.headers['idempotent-replay']).toBeUndefined();
    expect(b.json().vendor.id).not.toBe(a.json().vendor.id);
  });

  it('no search / export / report / autocomplete / dashboard endpoints without a leak test here', () => {
    // Covered: GET /api/reports/tax ("the tax summary counts only tenant A ..." below).
    // Phase 5 reports and dashboard: "Phase 5 reports and dashboard use only tenant A rows" below.
    const covered = new Set([
      'GET /api/reports/tax',
      'GET /api/dashboard',
      'GET /api/reports/fast-movers',
      'GET /api/reports/abc',
      'GET /api/reports/slow-stock',
      'GET /api/export', // "the data export holds only tenant A rows" below
    ]);
    const risky = ALL_ROUTES.filter(
      (r) => /search|export|report|autocomplete|dashboard|suggest/i.test(r.url) && !covered.has(label(r)),
    );
    expect(risky.map(label)).toEqual([]);
  });

  it('the data export holds only tenant A rows (D-142)', async () => {
    const res = await call(env.app, { url: '/api/export', host: A.host, token: A.admin.token });
    expect(res.statusCode).toBe(200);
    const text = unzipFiles(res.rawPayload)
      .map((e) => e.data.toString('utf8'))
      .join(' ');
    expect(text).toContain(A.id);
    expect(text).not.toContain(B.id);
    for (const id of await bIds()) expect(text).not.toContain(id);
    // B's own export (same request shape) holds none of A's ids either.
    const resB = await call(env.app, { url: '/api/export', host: B.host, token: B.admin.token });
    const textB = unzipFiles(resB.rawPayload)
      .map((e) => e.data.toString('utf8'))
      .join(' ');
    expect(textB).not.toContain(A.id);
    // D-152: A's token on B's host still exports A (the token names the tenant), never B.
    const cross = await call(env.app, { url: '/api/export', host: B.host, token: A.admin.token });
    expect(cross.statusCode).toBe(200);
    const textCross = unzipFiles(cross.rawPayload)
      .map((e) => e.data.toString('utf8'))
      .join(' ');
    expect(textCross).toContain(A.id);
    expect(textCross).not.toContain(B.id);
  });

  it('Phase 5 reports and dashboard use only tenant A rows', async () => {
    const get = async (url: string) =>
      (await call(env.app, { url, host: A.host, token: A.admin.token })).json();
    const aItems = new Set(
      (await env.platform.selectFrom('item').select('id').where('tenant_id', '=', A.id).execute()).map(
        (r) => r.id,
      ),
    );
    const fm = await get('/api/reports/fast-movers?limit=500');
    const abc = await get('/api/reports/abc');
    const slow = await get('/api/reports/slow-stock?slowDays=1&deadDays=2');
    expect(fm.rows.length).toBeGreaterThan(0);
    for (const row of [...fm.rows, ...abc.rows, ...slow.rows]) expect(aItems.has(row.item.id)).toBe(true);
    const d = await get('/api/dashboard');
    const { rows } = await sql<{ v: string }>`
      SELECT coalesce(sum(sb.qty_on_hand * b.unit_cost), 0)::numeric(18,2)::text AS v
      FROM stock_balance sb JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
      WHERE sb.tenant_id = ${A.id}`.execute(env.platform);
    expect(d.stockValue).toBe(rows[0]!.v);
    expect(d.cashToCollect.total).toBe((await get('/api/receivables')).totals.total);
    for (const a of d.stockAlerts.rows) expect(aItems.has(a.item.id)).toBe(true);
    for (const o of d.deliveries.rows) {
      const own = await env.platform
        .selectFrom('purchase_order')
        .select('id')
        .where('tenant_id', '=', A.id)
        .where('id', '=', o.id)
        .executeTakeFirst();
      expect(own).toBeDefined();
    }
  });

  it('receivables and payables count only tenant A parties and amounts', async () => {
    for (const [url, kind] of [
      ['/api/receivables', 'customer'],
      ['/api/payables', 'vendor'],
    ] as const) {
      const res = (await call(env.app, { url, host: A.host, token: A.admin.token })).json();
      const aParties = new Set(
        (await env.platform.selectFrom(kind).select('id').where('tenant_id', '=', A.id).execute()).map(
          (r) => r.id,
        ),
      );
      expect(res.rows.length, url).toBeGreaterThan(0);
      for (const row of res.rows) expect(aParties.has(row.partyId), url).toBe(true);
    }
    const r = (await call(env.app, { url: '/api/receivables', host: A.host, token: A.admin.token })).json();
    const { rows } = await sql<{ b: string }>`
      SELECT ((SELECT coalesce(sum(grand_total), 0) FROM sale WHERE tenant_id = ${A.id} AND status = 'posted')
            - (SELECT coalesce(sum(credit_total), 0) FROM sales_return WHERE tenant_id = ${A.id} AND status = 'posted')
            - (SELECT coalesce(sum(amount), 0) FROM payment
                WHERE tenant_id = ${A.id} AND direction = 'in' AND status = 'posted'))::numeric(18,2)::text AS b`.execute(
      env.platform,
    );
    expect(r.totals.total).toBe(rows[0]!.b);
  });

  it('the tax summary counts only tenant A documents and receipts', async () => {
    const asB = (method: 'GET' | 'POST', url: string, body?: unknown) =>
      call(env.app, { method, url, host: B.host, token: B.admin.token, body });
    const url = '/api/reports/tax?from=2000-01-01&to=2100-12-31';
    const aBefore = (await call(env.app, { url, host: A.host, token: A.admin.token })).json();
    // B records a withholding receipt and has VAT of its own; A's numbers must not move.
    const bWht = (
      await asB('POST', '/api/tax-rates', { kind: 'withholding', name: 'B WHT', ratePct: '2' })
    ).json().rate.id;
    const today = (await asB('GET', `/api/sales/${bRefs.sale}`)).json().sale.saleDate;
    const rec = await asB('POST', '/api/withholdings', {
      direction: 'in',
      docId: bRefs.sale,
      date: today,
      taxRateId: bWht,
      receiptNo: 'B-ONLY',
    });
    expect(rec.statusCode, rec.body).toBe(201);
    const aAfter = (await call(env.app, { url, host: A.host, token: A.admin.token })).json();
    expect(aAfter).toEqual(aBefore);
    const bView = (await asB('GET', url)).json();
    expect(bView.withholding.receipts.map((r: { receiptNo: string }) => r.receiptNo)).toContain('B-ONLY');
    expect(JSON.stringify(aAfter)).not.toContain('B-ONLY');
  });

  it('customer prices for tenant B items return nothing', async () => {
    const res = await call(env.app, {
      url: `/api/customers/${aRefs.customer}/prices?itemIds=${bRefs.item}`,
      host: A.host,
      token: A.admin.token,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ prices: [] });
  });
});

describe('§8.3 references to tenant B rows inside request bodies are refused', () => {
  const send = (url: string, body: unknown, method: 'POST' | 'PATCH' = 'POST') =>
    call(env.app, { method, url, host: A.host, token: A.admin.token, body });
  let aCat: string;
  let aUnit: string;
  let aWht: string;
  let n = 0;
  beforeAll(async () => {
    aCat = (await send('/api/categories', { name: 'Ref probe' })).json().category.id;
    aWht = (await send('/api/tax-rates', { kind: 'withholding', name: 'WHT probe', ratePct: '3' })).json()
      .rate.id;
    aUnit = (await call(env.app, { url: '/api/units', host: A.host, token: A.admin.token })).json().units[0]
      .id;
  });
  const day = '2026-01-01';
  const po = (extra: object) => ({
    vendorId: aRefs.vendor,
    orderDate: day,
    lines: [{ itemId: aRefs.item, qty: '1', unitPrice: '1' }],
    ...extra,
  });
  const pur = (extra: object) => ({
    vendorId: aRefs.vendor,
    storeId: aRefs.store,
    purchaseDate: day,
    lines: [{ itemId: aRefs.item, qty: '1', unitPrice: '1' }],
    ...extra,
  });
  const trf = (extra: object) => ({
    fromStoreId: aRefs.store,
    toStoreId: aRefs.store2,
    transferDate: day,
    lines: [{ itemId: aRefs.item, qty: '1' }],
    ...extra,
  });
  const adj = (extra: object) => ({
    storeId: aRefs.store,
    adjustmentDate: day,
    reason: 'count',
    lines: [{ itemId: aRefs.item, qtyDelta: '-1' }],
    ...extra,
  });
  const ret = (extra: object) => ({
    vendorId: aRefs.vendor,
    storeId: aRefs.store,
    returnDate: day,
    lines: [{ itemId: aRefs.item, qty: '1', batchId: aRefs.batch }],
    ...extra,
  });
  const sal = (extra: object) => ({
    customerId: aRefs.customer,
    storeId: aRefs.store,
    saleDate: day,
    paymentType: 'cash',
    lines: [{ itemId: aRefs.item, qty: '1' }],
    ...extra,
  });
  const srt = (extra: object) => ({
    saleId: aRefs.sale,
    returnDate: day,
    lines: [{ saleLineId: aRefs.saleLine, qty: '1' }],
    ...extra,
  });
  const wht = (extra: object) => ({ direction: 'in', date: day, receiptNo: 'WH-PROBE', ...extra });
  const pay = (extra: object) => ({
    direction: 'in',
    partyId: aRefs.customer,
    date: day,
    amount: '1',
    method: 'cash',
    ...extra,
  });
  const item = (extra: object) => ({
    sku: `REF-${++n}`,
    name: 'Probe',
    categoryId: aCat,
    baseUomId: aUnit,
    ...extra,
  });

  it.each([
    ['item in a B category', '/api/items', () => item({ categoryId: bRefs.category })],
    ['item with a B unit', '/api/items', () => item({ baseUomId: bRefs.unit })],
    ['item with a B attribute', '/api/items', () => item({ attributes: { [bRefs.attribute]: 'x' } })],
    [
      'item with a B unit conversion',
      '/api/items',
      () => item({ conversions: [{ uomId: bRefs.unit, factor: '2' }] }),
    ],
    [
      'item with a B store reorder level',
      '/api/items',
      () => item({ reorder: [{ storeId: bRefs.store, minQty: '1' }] }),
    ],
    [
      'item with a B group price',
      '/api/items',
      () => item({ groupPrices: [{ groupId: bRefs.group, price: '1' }] }),
    ],
    ['item with a B tax rate', '/api/items', () => item({ taxRateId: bRefs.tax })],
    ['category under a B parent', '/api/categories', () => ({ name: 'X', parentId: bRefs.category })],
    ['customer in a B group', '/api/customers', () => ({ name: 'X', groupId: bRefs.group })],
    [
      'store run by a B user',
      '/api/stores',
      () => ({ code: 'X1', name: 'X', responsibleUserId: bRefs.user }),
    ],
    // Phase 3 documents
    ['PO with a B vendor', '/api/purchase-orders', () => po({ vendorId: bRefs.vendor })],
    [
      'PO with a B item',
      '/api/purchase-orders',
      () => po({ lines: [{ itemId: bRefs.item, qty: '1', unitPrice: '1' }] }),
    ],
    ['PO delivering to a B store', '/api/purchase-orders', () => po({ deliverToStoreId: bRefs.store })],
    ['purchase with a B vendor', '/api/purchases', () => pur({ vendorId: bRefs.vendor })],
    ['purchase into a B store', '/api/purchases', () => pur({ storeId: bRefs.store })],
    [
      'purchase of a B item',
      '/api/purchases',
      () => pur({ lines: [{ itemId: bRefs.item, qty: '1', unitPrice: '1' }] }),
    ],
    ['purchase against a B order', '/api/purchases', () => pur({ orderId: bRefs.order })],
    [
      'purchase against an A order with a B order line',
      '/api/purchases',
      () =>
        pur({
          orderId: aRefs.order,
          lines: [{ itemId: aRefs.item, qty: '1', unitPrice: '1', orderLineId: bRefs.orderLine }],
        }),
    ],
    ['transfer from a B store', '/api/transfers', () => trf({ fromStoreId: bRefs.store })],
    ['transfer to a B store', '/api/transfers', () => trf({ toStoreId: bRefs.store })],
    ['transfer of a B item', '/api/transfers', () => trf({ lines: [{ itemId: bRefs.item, qty: '1' }] })],
    ['adjustment in a B store', '/api/adjustments', () => adj({ storeId: bRefs.store })],
    [
      'adjustment of a B item',
      '/api/adjustments',
      () => adj({ lines: [{ itemId: bRefs.item, qtyDelta: '-1' }] }),
    ],
    [
      'adjustment taking from a B batch',
      '/api/adjustments',
      () => adj({ lines: [{ itemId: aRefs.item, qtyDelta: '-1', batchId: bRefs.batch }] }),
    ],
    ['return to a B vendor', '/api/purchase-returns', () => ret({ vendorId: bRefs.vendor })],
    ['return of a B purchase', '/api/purchase-returns', () => ret({ purchaseId: bRefs.purchase })],
    [
      'return naming a B purchase line',
      '/api/purchase-returns',
      () => ret({ lines: [{ itemId: aRefs.item, qty: '1', purchaseLineId: bRefs.purchaseLine }] }),
    ],
    [
      'return from a B batch',
      '/api/purchase-returns',
      () => ret({ lines: [{ itemId: aRefs.item, qty: '1', batchId: bRefs.batch }] }),
    ],
    // Phase 4
    ['sale to a B customer', '/api/sales', () => sal({ customerId: bRefs.customer })],
    ['sale from a B store', '/api/sales', () => sal({ storeId: bRefs.store })],
    ['sale of a B item', '/api/sales', () => sal({ lines: [{ itemId: bRefs.item, qty: '1' }] })],
    [
      'sale line with a B tax rate',
      '/api/sales',
      () => sal({ lines: [{ itemId: aRefs.item, qty: '1', taxRateId: bRefs.tax }] }),
    ],
    ['return of a B sale', '/api/sales-returns', () => srt({ saleId: bRefs.sale })],
    [
      'return of an A sale naming a B sale line',
      '/api/sales-returns',
      () => srt({ lines: [{ saleLineId: bRefs.saleLine, qty: '1' }] }),
    ],
    ['sales return into a B store', '/api/sales-returns', () => srt({ storeId: bRefs.store })],
    ['payment from a B customer', '/api/payments', () => pay({ partyId: bRefs.customer })],
    ['payment to a B vendor', '/api/payments', () => pay({ direction: 'out', partyId: bRefs.vendor })],
    [
      'payment allocated to a B sale',
      '/api/payments',
      () => pay({ allocations: [{ docId: bRefs.sale, amount: '1' }] }),
    ],
    [
      'vendor payment allocated to a B purchase',
      '/api/payments',
      () =>
        pay({
          direction: 'out',
          partyId: aRefs.vendor,
          allocations: [{ docId: bRefs.purchase, amount: '1' }],
        }),
    ],
    [
      'A payment allocated to a B sale',
      '/api/payments/:payment/allocate',
      () => ({ allocations: [{ docId: bRefs.sale, amount: '1' }] }),
    ],
    // D-123 / D-114a
    [
      'purchase line with a B tax rate',
      '/api/purchases',
      () => pur({ lines: [{ itemId: aRefs.item, qty: '1', unitPrice: '1', taxRateId: bRefs.tax }] }),
    ],
    [
      'withholding receipt on a B sale',
      '/api/withholdings',
      () => wht({ docId: bRefs.sale, taxRateId: aWht }),
    ],
    [
      'withholding receipt on a B purchase',
      '/api/withholdings',
      () => wht({ direction: 'out', docId: bRefs.purchase, taxRateId: aWht }),
    ],
    [
      'withholding receipt with a B tax rate',
      '/api/withholdings',
      () => wht({ docId: aRefs.sale, taxRateId: bRefs.tax }),
    ],
  ])('%s -> 400, B unchanged', async (_l, rawUrl, body) => {
    const url = rawUrl.replace(':payment', aRefs.payment);
    const before = await snapshotB();
    const res = await send(url, body());
    expect(res.statusCode, res.body).toBe(400);
    expect(await snapshotB()).toBe(before);
  });

  it('moving an A category under a B category -> 400', async () => {
    const before = await snapshotB();
    const res = await send(`/api/categories/${aCat}`, { parentId: bRefs.category }, 'PATCH');
    expect(res.statusCode).toBe(400);
    expect(await snapshotB()).toBe(before);
  });

  it('CSV import cannot reach B categories or customer groups by name', async () => {
    const asB = (url: string, body: unknown) =>
      call(env.app, { method: 'POST', url, host: B.host, token: B.admin.token, body });
    await asB('/api/categories', { name: 'Bonly category' });
    await asB('/api/customer-groups', { name: 'Bonly group' });
    const before = await snapshotB();
    const items = await send('/api/import/items', {
      csv: 'sku,name,category,base_unit\nIMP-1,X,Bonly category,pcs',
      dryRun: false,
    });
    expect(items.statusCode).toBe(422);
    expect(items.json().errors[0].messages.join(' ')).toMatch(/not found/);
    const cust = await send('/api/import/customers', { csv: 'name,group\nX,Bonly group', dryRun: false });
    expect(cust.statusCode).toBe(422);
    expect(cust.json().errors[0].messages.join(' ')).toMatch(/not found/);
    expect(await snapshotB()).toBe(before);
  });
});

describe('§8.6 pooled connections at API level', () => {
  it('interleaved A and B requests on an app pool of size 1 never bleed', async () => {
    const tiny = await startTestApp({ appPoolMax: 1 });
    try {
      const aIds = new Set(
        (await env.platform.selectFrom('app_user').select('id').where('tenant_id', '=', A.id).execute()).map(
          (r) => r.id,
        ),
      );
      const bIds = new Set(
        (await env.platform.selectFrom('app_user').select('id').where('tenant_id', '=', B.id).execute()).map(
          (r) => r.id,
        ),
      );
      const reqs = Array.from({ length: 30 }, (_, i) => {
        const t = i % 2 === 0 ? A : B;
        return call(tiny.app, { url: '/api/users', host: t.host, token: t.admin.token }).then((res) => ({
          t,
          res,
        }));
      });
      for (const { t, res } of await Promise.all(reqs)) {
        expect(res.statusCode).toBe(200);
        const ids: string[] = res.json().users.map((u: { id: string }) => u.id);
        const mine = t === A ? aIds : bIds;
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.every((id) => mine.has(id))).toBe(true);
      }
    } finally {
      await tiny.close();
    }
  });
});

describe('§8.8 files: logos cannot be fetched across tenants', () => {
  it('the logo needs a signed-in user (D-152: no public logo URL)', async () => {
    expect((await call(env.app, { url: '/api/branding/logo' })).statusCode).toBe(401);
  });

  let aLogo: Buffer;
  beforeAll(async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#0F6E56' } })
      .png()
      .toBuffer();
    const mp = await multipartPng(png);
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/settings/logo',
      host: A.host,
      token: A.admin.token,
      ip: '10.1.1.1',
      headers: mp.headers,
      rawBody: mp.payload,
    });
    expect(res.statusCode).toBe(200);
    aLogo = (await call(env.app, { url: '/api/branding/logo', token: A.admin.token })).rawPayload;
  });

  it("A's token gets A's logo; B's token (no logo) gets nothing", async () => {
    expect(aLogo.length).toBeGreaterThan(0);
    expect((await call(env.app, { url: '/api/branding/logo', token: B.admin.token })).statusCode).toBe(404);
  });

  it('path guessing does not work', async () => {
    const aKey = (
      await env.platform
        .selectFrom('tenant')
        .select('logo_path')
        .where('id', '=', A.id)
        .executeTakeFirstOrThrow()
    ).logo_path!;
    for (const url of [
      `/${aKey}`,
      `/storage/${aKey}`,
      `/api/branding/logo/../../${aKey}`,
      `/api/branding/logo?path=${aKey}`,
      `/api/public/logo`,
      `/api/public/${aKey}`,
    ]) {
      const res = await call(env.app, { url, token: B.admin.token });
      expect(res.statusCode, url).toBe(404);
    }
  });

  it("even if B's logo_path pointed at A's file, B's token gets nothing", async () => {
    const aKey = (
      await env.platform
        .selectFrom('tenant')
        .select('logo_path')
        .where('id', '=', A.id)
        .executeTakeFirstOrThrow()
    ).logo_path!;
    await sql`UPDATE tenant SET logo_path = ${aKey} WHERE id = ${B.id}`.execute(env.platform);
    try {
      expect((await call(env.app, { url: '/api/branding/logo', token: B.admin.token })).statusCode).toBe(404);
    } finally {
      await sql`UPDATE tenant SET logo_path = NULL WHERE id = ${B.id}`.execute(env.platform);
    }
  });

  // D-135: logos live in the database (table tenant_file, tenant_id + RLS), so a deploy cannot lose them.
  it("A's logo is a tenant_file row of A, invisible inside B's transaction", async () => {
    const aKey = (
      await env.platform
        .selectFrom('tenant')
        .select('logo_path')
        .where('id', '=', A.id)
        .executeTakeFirstOrThrow()
    ).logo_path!;
    const rows = await env.platform
      .selectFrom('tenant_file')
      .select(['tenant_id', 'key', 'content_type'])
      .where('key', '=', aKey)
      .execute();
    expect(rows).toEqual([{ tenant_id: A.id, key: aKey, content_type: 'image/png' }]);

    const seenByB = await withTenant(env.db, B.id, (trx) =>
      trx.selectFrom('tenant_file').select('key').execute(),
    );
    expect(seenByB).toEqual([]);
    // B cannot write a file under A's tenant id either (RLS WITH CHECK).
    await expect(
      withTenant(env.db, B.id, (trx) =>
        trx
          .insertInto('tenant_file')
          .values({ tenant_id: A.id, key: 'x', content_type: 'image/png', data: Buffer.from('x') })
          .execute(),
      ),
    ).rejects.toThrow();
  });

  it('a new logo replaces the old file; removing the logo deletes it', async () => {
    const upload = async (colour: string) => {
      const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: colour } })
        .png()
        .toBuffer();
      const mp = await multipartPng(png);
      const res = await call(env.app, {
        method: 'POST',
        url: '/api/settings/logo',
        host: B.host,
        token: B.admin.token,
        headers: mp.headers,
        rawBody: mp.payload,
      });
      expect(res.statusCode).toBe(200);
    };
    const bFiles = () =>
      env.platform.selectFrom('tenant_file').select('key').where('tenant_id', '=', B.id).execute();

    await upload('#112233');
    await upload('#445566');
    const files = await bFiles();
    expect(files).toHaveLength(1);
    const bKey = (
      await env.platform
        .selectFrom('tenant')
        .select('logo_path')
        .where('id', '=', B.id)
        .executeTakeFirstOrThrow()
    ).logo_path;
    expect(files[0]!.key).toBe(bKey);
    expect((await call(env.app, { url: '/api/branding/logo', token: B.admin.token })).statusCode).toBe(200);

    const del = await call(env.app, {
      method: 'DELETE',
      url: '/api/settings/logo',
      host: B.host,
      token: B.admin.token,
    });
    expect(del.statusCode).toBe(200);
    expect(await bFiles()).toEqual([]);
    expect((await call(env.app, { url: '/api/branding/logo', token: B.admin.token })).statusCode).toBe(404);
    // A's logo is untouched by B's changes.
    expect((await call(env.app, { url: '/api/branding/logo', token: A.admin.token })).statusCode).toBe(200);
  });

  it('rejects SVG and non-images, whatever the client claims', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const mp = await multipartPng(svg); // labelled image/png on purpose
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/settings/logo',
      host: A.host,
      token: A.admin.token,
      ip: '10.1.1.2',
      headers: mp.headers,
      rawBody: mp.payload,
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('D-152: the host chooses nothing', () => {
  it.each(['acme.ezitrd.test', 'ezitrd.test', 'evil.com', '127.0.0.1:4000'].map((h) => [h]))(
    'the sign-in page settings on host %s name no business',
    async (host) => {
      const res = await call(env.app, {
        url: '/api/public/branding',
        host,
        headers: { 'x-forwarded-host': B.host },
      });
      expect(res.statusCode).toBe(200);
      expect(Object.keys(res.json())).toEqual(['languages']);
    },
  );

  it("signing in on B's host with a user only A has opens A", async () => {
    const aUser = await addUser(env, A, 'sales');
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/auth/login',
      host: B.host,
      headers: { 'x-forwarded-host': B.host },
      body: { email: aUser.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().workspace.id).toBe(A.id);
  });

  it('choosing B for a user only A has fails like a wrong password', async () => {
    const aUser = await addUser(env, A, 'sales');
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: aUser.email, password: PASSWORD, workspaceId: B.id },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it("B's session cookie refreshes into B, whatever host the request names", async () => {
    const b = await login(env, B.host, B.admin.email);
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/auth/refresh',
      host: A.host,
      cookie: b.cookie,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().workspace.id).toBe(B.id);
  });
});

describe('§8.11 role matrix: every signed-in route x every preset role', () => {
  const cases = userRoutes.flatMap((r) =>
    PRESET_ROLE_CODES.map((role) => [`${label(r)} as ${role}`, r, role] as const),
  );
  it.each(cases)('%s', async (_l, r, role) => {
    const allowed =
      r.auth === 'user' &&
      (r.permission === 'signed-in' || PRESET_ROLE_PERMISSIONS[role].includes(r.permission));
    // Skip routes whose real effect would break later cases (none in Phase 1 except deleting the logo: harmless).
    const res = await call(env.app, {
      method: r.method,
      url: urlWith(r, RANDOM_ID),
      host: A.host,
      token: usersByRole[role].token,
      body: sampleBody(r),
    });
    if (allowed) {
      expect(
        [401, 403],
        `${label(r)} should be allowed for ${role}, got ${res.statusCode} ${res.body}`,
      ).not.toContain(res.statusCode);
    } else {
      expect(res.statusCode, `${label(r)} should be forbidden for ${role}`).toBe(403);
    }
  });
});

describe('D-153 step 7: support access granted by A gives nothing in B', () => {
  const grantA = async () => {
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/settings/support-access',
      host: A.host,
      token: A.admin.token,
      body: {},
    });
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  const supportToken = (tenantId: string, grantId: string) =>
    signSupportToken(
      env.config.platformAdmin!.jwtSecret,
      { staffId: RANDOM_ID, staffName: 'Probe', tenantId, grantId },
      600,
    );

  it("A's grant and its log are invisible in B's transaction, and B cannot write under A", async () => {
    const gid = await grantA();
    await call(env.app, { url: '/api/items', token: await supportToken(A.id, gid) });
    const seen = await withTenant(env.db, B.id, async (trx) => ({
      grants: await trx.selectFrom('support_grant').select('id').execute(),
      log: await trx.selectFrom('support_access_log').select('id').execute(),
    }));
    expect(seen).toEqual({ grants: [], log: [] });
    const bAdmin = await env.platform
      .selectFrom('app_user')
      .select('id')
      .where('tenant_id', '=', B.id)
      .executeTakeFirstOrThrow();
    await expect(
      withTenant(env.db, B.id, (trx) =>
        trx
          .insertInto('support_grant')
          .values({ tenant_id: A.id, granted_by: bAdmin.id, until: new Date(Date.now() + 3_600_000) })
          .execute(),
      ),
    ).rejects.toThrow();
    const sb = await call(env.app, {
      url: '/api/settings/support-access',
      host: B.host,
      token: B.admin.token,
    });
    expect(sb.json()).toEqual({ grant: null, log: [] });
  });

  it("a support token naming B with A's grant is 404 everywhere in B; with A it works", async () => {
    const gid = await grantA();
    const forB = await supportToken(B.id, gid);
    for (const url of ['/api/me', '/api/items', '/api/customers', '/api/settings/support-access']) {
      const r = await call(env.app, { url, token: forB });
      expect(r.statusCode, url).toBe(404);
    }
    expect(
      (await call(env.app, { url: '/api/items', token: await supportToken(A.id, gid) })).statusCode,
    ).toBe(200);
    const bLog = await env.platform
      .selectFrom('support_access_log')
      .select('id')
      .where('tenant_id', '=', B.id)
      .execute();
    expect(bLog).toEqual([]);
  });

  it('every signed-in route refuses a support token for anything but GET', async () => {
    const gid = await grantA();
    const token = await supportToken(A.id, gid);
    for (const r of userRoutes.filter((x) => x.method !== 'GET')) {
      const res = await call(env.app, {
        method: r.method,
        url: urlWith(r, RANDOM_ID),
        token,
        body: sampleBody(r),
      });
      expect(res.statusCode, label(r)).toBe(403);
    }
  });
});

describe('route table guards (so new routes cannot dodge the generated tests)', () => {
  it('every signed-in route with :id declares which table the id belongs to', () => {
    const missing = userRoutes.filter((r) => r.url.includes(':id') && !r.idOf).map(label);
    expect(missing).toEqual([]);
  });

  it('every public route is on the reviewed allow-list', () => {
    const PUBLIC_OK = [
      'POST /api/auth/login',
      'POST /api/auth/refresh',
      'POST /api/auth/logout',
      'POST /api/auth/forgot-password',
      'POST /api/auth/reset-password',
      'POST /api/auth/accept-invite',
      'GET /api/public/branding',
    ];
    expect(
      ALL_ROUTES.filter((r) => r.auth === 'public')
        .map(label)
        .sort(),
    ).toEqual([...PUBLIC_OK].sort());
  });

  it('no two routes share method + url', () => {
    const labels = ALL_ROUTES.map(label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
