// D-142: tenant data export. One ZIP with a CSV per business table of the tenant, a README and the logo.
// Secrets (password hashes, sign-in tokens, session hashes, cached replies) never leave; every row is the
// tenant's own (the cross-tenant check is in api.tenancy.test.ts); a new tenant table must be listed as exported
// or not exported, so nothing is silently forgotten.
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPORT_TABLES, NOT_EXPORTED, OMITTED_COLUMNS } from '../src/services/export';
import { unzipFiles } from '../src/services/zip';
import { addUser, call, newTenant, startTestApp, type TestEnv, type TestTenant } from './helpers';

let env: TestEnv;
let T: TestTenant;
let files: Map<string, string>;
let res: Awaited<ReturnType<typeof call>>;
const BOM = String.fromCharCode(0xfeff);

/** CSV text -> rows of cells (enough for what the export writes: quoted cells, doubled quotes, CRLF). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  return rows;
}
const table = (name: string) => parseCsv(files.get(`${name}.csv`)!.replace(BOM, ''));

beforeAll(async () => {
  env = await startTestApp();
  T = await newTenant(env);
  const api = async (method: 'POST' | 'PATCH', url: string, body: unknown) => {
    const r = await call(env.app, { method, url, host: T.host, token: T.admin.token, body });
    if (r.statusCode >= 300) throw new Error(`${url} -> ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const store = (await call(env.app, { url: '/api/stores', host: T.host, token: T.admin.token })).json()
    .stores[0].id;
  const pcs = (await call(env.app, { url: '/api/units', host: T.host, token: T.admin.token })).json().units[0]
    .id;
  const cat = (await api('POST', '/api/categories', { name: 'Soap' })).category.id;
  const item = (
    await api('POST', '/api/items', { sku: 'S-1', name: 'ሳሙና, large', categoryId: cat, baseUomId: pcs })
  ).item.id;
  await api('POST', '/api/customers', { name: '=HYPERLINK("x")', phone: '+251911000000' });
  const adj = (
    await api('POST', '/api/adjustments', {
      storeId: store,
      adjustmentDate: new Date().toISOString().slice(0, 10),
      reason: 'opening',
      lines: [{ itemId: item, qtyDelta: '12.5', unitCost: '1420.0000' }],
    })
  ).adjustment.id;
  await api('POST', `/api/adjustments/${adj}/post`, {});

  res = await call(env.app, { url: '/api/export', host: T.host, token: T.admin.token });
  files = new Map(unzipFiles(res.rawPayload).map((e) => [e.name, e.data.toString('utf8')]));
}, 60_000);
afterAll(async () => env?.close());

describe('GET /api/export', () => {
  it('answers a ZIP download named after the tenant and the day', () => {
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(
      new RegExp(`^attachment; filename="ezitrd-${T.subdomain}-\\d{4}-\\d{2}-\\d{2}\\.zip"$`),
    );
  });

  it('holds README, tenant and one CSV per exported table, nothing else', () => {
    const expected = ['README.txt', 'tenant.csv', ...EXPORT_TABLES.map((t) => `${t}.csv`)].sort();
    expect([...files.keys()].sort()).toEqual(expected);
    for (const t of Object.keys(NOT_EXPORTED)) expect(files.has(`${t}.csv`)).toBe(false);
    expect(files.get('README.txt')).toContain('UTF-8');
  });

  it('keeps the data exactly: numbers as stored, Amharic text, commas', () => {
    const items = table('item');
    const name = items[0]!.indexOf('name');
    expect(items.slice(1).map((r) => r[name])).toEqual(['ሳሙና, large']);
    const batches = table('batch');
    expect(batches[1]![batches[0]!.indexOf('unit_cost')]).toBe('1420.0000');
    expect(batches[1]![batches[0]!.indexOf('qty_received')]).toBe('12.500');
  });

  it('defuses a formula typed as a name, keeps the phone number', () => {
    // Rows are ordered by (random) uuid and every tenant also has its "Walk-in customer": find ours by phone.
    const c = table('customer');
    const row = c.slice(1).find((r) => r[c[0]!.indexOf('phone')] === '+251911000000');
    expect(row?.[c[0]!.indexOf('name')]).toBe(`'=HYPERLINK("x")`);
  });

  it('never contains password hashes, TOTP secrets or token hashes', () => {
    const users = table('app_user');
    for (const col of OMITTED_COLUMNS.app_user!) expect(users[0]).not.toContain(col);
    expect(users[0]).toContain('email');
    const all = [...files.values()].join('\n');
    expect(all).not.toMatch(/\$argon2/);
  });

  it('every row belongs to the tenant', () => {
    for (const [name, text] of files) {
      if (!name.endsWith('.csv') || name === 'tenant.csv') continue;
      const rows = parseCsv(text.replace(BOM, ''));
      const col = rows[0]!.indexOf('tenant_id');
      expect(col, name).toBeGreaterThanOrEqual(0);
      for (const r of rows.slice(1)) expect(r[col], name).toBe(T.id);
    }
    const tenant = table('tenant');
    expect(tenant.length).toBe(2);
    expect(tenant[1]![tenant[0]!.indexOf('id')]).toBe(T.id);
  });

  it('is audited', async () => {
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = ${T.id} AND action = 'tenant.export'`.execute(
      env.platform,
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('needs settings.manage (a Manager gets 403)', async () => {
    const m = await addUser(env, T, 'manager', 'manager@example.com');
    const r = await call(env.app, { url: '/api/export', host: T.host, token: m.token });
    expect(r.statusCode).toBe(403);
  });

  it('works for a read-only tenant (people must be able to take their data out)', async () => {
    await sql`UPDATE tenant SET status = 'read_only' WHERE id = ${T.id}`.execute(env.platform);
    try {
      const r = await call(env.app, { url: '/api/export', host: T.host, token: T.admin.token });
      expect(r.statusCode).toBe(200);
    } finally {
      await sql`UPDATE tenant SET status = 'trial' WHERE id = ${T.id}`.execute(env.platform);
    }
  });

  it('every tenant table in the database is either exported or listed as not exported', async () => {
    const { rows } = await sql<{ t: string }>`
      SELECT c.table_name AS t FROM information_schema.columns c
      JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND x.table_type = 'BASE TABLE'
      ORDER BY 1`.execute(env.platform);
    const listed = new Set<string>([...EXPORT_TABLES, ...Object.keys(NOT_EXPORTED)]);
    expect(rows.map((r) => r.t).filter((t) => !listed.has(t))).toEqual([]);
    expect([...listed].filter((t) => !rows.some((r) => r.t === t))).toEqual([]);
  });
});
