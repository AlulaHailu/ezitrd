// CSV import: per-row errors, all-or-nothing, dry run by default, attributes by column name.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, newTenant, startTestApp, type TestEnv, type TestTenant } from './helpers';

let env: TestEnv;
let T: TestTenant;
const api = (method: 'GET' | 'POST', url: string, body?: unknown) =>
  call(env.app, { method, url, host: T.host, token: T.admin.token, body });

beforeAll(async () => {
  env = await startTestApp();
  T = await newTenant(env);
  const post = async (url: string, body: unknown) => (await api('POST', url, body)).json();
  const el = (await post('/api/categories', { name: 'Electronics' })).category.id;
  await post(`/api/categories/${el}/attributes`, { name: 'Brand', dataType: 'text', isRequired: true });
  const mob = (await post('/api/categories', { name: 'Mobile', parentId: el })).category.id;
  const scr = (await post('/api/categories', { name: 'Screen', parentId: mob })).category.id;
  await post(`/api/categories/${scr}/attributes`, {
    name: 'Screen type',
    dataType: 'select',
    options: ['OLED', 'LCD'],
  });
  // a second "Screen" elsewhere makes the bare name ambiguous
  const tv = (await post('/api/categories', { name: 'TV' })).category.id;
  await post('/api/categories', { name: 'Screen', parentId: tv });
  await post('/api/customer-groups', { name: 'Wholesale' });
}, 120_000);
afterAll(async () => env?.close());

const ITEMS_OK = [
  'sku,name,category,base_unit,default_price,attr:Brand,attr:Screen type',
  'SCR-1,OLED screen 6.1 in,Electronics > Mobile > Screen,pcs,2100,Samsung,OLED',
  '"SCR-2","LCD screen, 5.5 in", electronics>mobile>screen ,PCS,"1,450",Generic,lcd',
].join('\n');

describe('items import', () => {
  it('dry run (default) checks every row and writes nothing', async () => {
    const res = await api('POST', '/api/import/items', { csv: ITEMS_OK });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ dryRun: true, rowCount: 2, valid: false, imported: 0 });
    // "1,450" is not a valid price (no thousands separators in money): reported on its line
    expect(res.json().errors).toEqual([
      { line: 3, messages: ['default_price: Use a number like 2100 or 2100.50'] },
    ]);
    expect((await api('GET', '/api/items')).json().total).toBe(0);
  });

  it('reports every bad row with its line number and imports nothing when any row is bad', async () => {
    const csv = [
      'sku,name,category,base_unit,attr:Brand,attr:Screen type,attr:Colour',
      'A1,Good row,Electronics > Mobile > Screen,pcs,Samsung,OLED,',
      'A2,No brand,Electronics > Mobile > Screen,pcs,,OLED,',
      'A3,Ambiguous,Screen,pcs,X,,',
      'A4,Bad unit,Electronics,litres,X,,',
      'A5,Bad option,Electronics > Mobile > Screen,pcs,X,Plasma,',
      'A6,Unknown attr,Electronics,pcs,X,,Red',
      'A1,Duplicate SKU in file,Electronics,pcs,X,,',
    ].join('\n');
    const res = await api('POST', '/api/import/items', { csv, dryRun: false });
    expect(res.statusCode).toBe(422);
    const body = res.json();
    expect(body.imported).toBe(0);
    const byLine = Object.fromEntries(
      body.errors.map((e: { line: number; messages: string[] }) => [e.line, e.messages.join(' | ')]),
    );
    expect(Object.keys(byLine).map(Number)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(byLine[3]).toBe('Required: Brand.');
    expect(byLine[4]).toMatch(/matches 2 categories/);
    expect(byLine[5]).toMatch(/base_unit: "litres" is not a unit code/);
    expect(byLine[6]).toMatch(/Screen type: "Plasma" is not one of OLED, LCD/);
    expect(byLine[7]).toMatch(/has no attribute "colour"/);
    expect(byLine[8]).toMatch(/SKU/);
    expect((await api('GET', '/api/items')).json().total).toBe(0);
  });

  it('imports a clean file, with attributes, in one go', async () => {
    const csv = ITEMS_OK.replace('"1,450"', '1450');
    const res = await api('POST', '/api/import/items', { csv, dryRun: false });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ valid: true, imported: 2, errors: [] });
    const list = (await api('GET', '/api/items?q=scr-2')).json().items;
    const item = (await api('GET', `/api/items/${list[0].id}`)).json().item;
    expect(item.name).toBe('LCD screen, 5.5 in');
    expect(item.defaultSalePrice).toBe('1450.00');
    expect(
      Object.fromEntries(item.attributes.map((a: { name: string; value: unknown }) => [a.name, a.value])),
    ).toEqual({
      Brand: 'Generic',
      'Screen type': 'LCD',
    });
  });

  it('refuses unknown or missing columns before reading rows', async () => {
    const res = await api('POST', '/api/import/items', { csv: 'sku,name,cost\nX,Y,10' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(
      /Missing column\(s\): category, base_unit\. Unknown column\(s\): cost\./,
    );
  });

  it('refuses a broken file', async () => {
    const res = await api('POST', '/api/import/items', { csv: 'sku,name\n"open' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/could not be read/);
  });
});

describe('vendors and customers import', () => {
  it('imports vendors', async () => {
    const csv =
      'Name,Phone,Currency,Payment_Terms_Days\nShenzhen Parts Ltd,+86 1,usd,30\nAddis Supply,0911,,';
    const res = await api('POST', '/api/import/vendors', { csv, dryRun: false });
    expect(res.json()).toMatchObject({ imported: 2 });
    const v = (await api('GET', '/api/vendors?q=shenzhen')).json().vendors[0];
    expect(v).toMatchObject({ defaultCurrency: 'USD', paymentTermsDays: 30 });
  });

  it('customers: group by name, type words, bad numbers reported per row', async () => {
    const csv = [
      'name,type,group,credit_limit,payment_terms_days,email',
      'Kebede Hardware,wholesale,wholesale,500000,30,kebede@example.com',
      'Walk-in 2,one-time,,,,',
      'Bad,retail,Nope,abc,x,not-an-email',
    ].join('\n');
    const dry = (await api('POST', '/api/import/customers', { csv })).json();
    expect(dry.errors).toHaveLength(1);
    expect(dry.errors[0].line).toBe(4);
    const msg = dry.errors[0].messages.join(' | ');
    for (const part of ['group: "Nope" not found', 'payment_terms_days', 'type', 'credit_limit', 'email'])
      expect(msg).toContain(part);
    const fixed = csv.split('\n').slice(0, 3).join('\n');
    expect((await api('POST', '/api/import/customers', { csv: fixed, dryRun: false })).json().imported).toBe(
      2,
    );
    const k = (await api('GET', '/api/customers?q=kebede')).json().customers[0];
    expect(k).toMatchObject({ group: { name: 'Wholesale' }, creditLimit: '500000.00', paymentTermsDays: 30 });
  });
});
