// Phase 2 acceptance: the Electronics -> Mobile -> Screen example end to end, category moves per D-86,
// and the catalog rules (units, reorder levels, group prices, stores, tax hidden unless enabled).
import { withTenant } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, call, newTenant, startTestApp, type TestEnv, type TestTenant } from './helpers';

let env: TestEnv;
let T: TestTenant;

const api = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown,
  token = T.admin.token,
) => call(env.app, { method, url, host: T.host, token, body });
async function ok(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
  const res = await api(method, url, body);
  if (res.statusCode >= 300) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
  return res.statusCode === 204 ? null : res.json();
}

let units: Record<string, string>;
let mainStore: string;
const cat = {} as Record<'electronics' | 'mobile' | 'screen' | 'battery' | 'hardware', string>;
const attr = {} as Record<'brand' | 'warranty' | 'condition' | 'model' | 'screenType', string>;

beforeAll(async () => {
  env = await startTestApp();
  T = await newTenant(env);
  units = Object.fromEntries(
    (await ok('GET', '/api/units')).units.map((u: { code: string; id: string }) => [u.code, u.id]),
  );
  mainStore = (await ok('GET', '/api/stores')).stores[0].id;
}, 120_000);
afterAll(async () => env?.close());

describe('worked example: Electronics > Mobile > Screen (docs/01, Items mockup)', () => {
  it('builds the tree with attributes on each level', async () => {
    cat.electronics = (await ok('POST', '/api/categories', { name: 'Electronics' })).category.id;
    cat.mobile = (
      await ok('POST', '/api/categories', { name: 'Mobile', parentId: cat.electronics })
    ).category.id;
    cat.screen = (await ok('POST', '/api/categories', { name: 'Screen', parentId: cat.mobile })).category.id;
    cat.battery = (
      await ok('POST', '/api/categories', { name: 'Battery', parentId: cat.mobile })
    ).category.id;
    cat.hardware = (await ok('POST', '/api/categories', { name: 'Hardware' })).category.id;

    const add = async (c: string, body: object) =>
      (await ok('POST', `/api/categories/${c}/attributes`, body)).attribute.id as string;
    attr.brand = await add(cat.electronics, { name: 'Brand', dataType: 'text', isRequired: true });
    attr.warranty = await add(cat.electronics, { name: 'Warranty months', dataType: 'number', sortOrder: 1 });
    attr.condition = await add(cat.mobile, {
      name: 'Condition',
      dataType: 'select',
      options: ['New', 'Refurbished'],
    });
    attr.model = await add(cat.screen, { name: 'Model', dataType: 'text', isRequired: true });
    attr.screenType = await add(cat.screen, {
      name: 'Screen type',
      dataType: 'select',
      options: ['OLED', 'LCD', 'AMOLED'],
      isRequired: true,
    });
  });

  it('Screen inherits Brand and Warranty from Electronics and Condition from Mobile ("Defined in")', async () => {
    const res = await ok('GET', `/api/categories/${cat.screen}`);
    expect(res.path.map((p: { name: string }) => p.name)).toEqual(['Electronics', 'Mobile', 'Screen']);
    expect(
      res.attributes.map((a: { name: string; definedIn: { name: string } }) => [a.name, a.definedIn.name]),
    ).toEqual([
      ['Brand', 'Electronics'],
      ['Warranty months', 'Electronics'],
      ['Condition', 'Mobile'],
      ['Model', 'Screen'],
      ['Screen type', 'Screen'],
    ]);
    // A sibling does not see Screen's attributes
    const bat = await ok('GET', `/api/categories/${cat.battery}`);
    expect(bat.attributes.map((a: { name: string }) => a.name)).toEqual([
      'Brand',
      'Warranty months',
      'Condition',
    ]);
  });

  let oled: string;
  it('creates the OLED item capturing Model and Screen type', async () => {
    const res = await api('POST', '/api/items', {
      sku: 'SCR-OLED-61',
      name: 'OLED screen 6.1 in',
      categoryId: cat.screen,
      baseUomId: units.pcs,
      defaultSalePrice: '2100',
      attributes: {
        [attr.brand]: 'Samsung',
        [attr.warranty]: '6',
        [attr.condition]: 'new', // matched case-insensitively, stored as the option text
        [attr.model]: 'iPhone 12',
        [attr.screenType]: 'OLED',
      },
      conversions: [{ uomId: units.ctn, factor: '12' }],
      reorder: [{ storeId: mainStore, minQty: '40', reorderQty: '100' }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const item = res.json().item;
    oled = item.id;
    expect(item.defaultSalePrice).toBe('2100.00');
    expect(item).not.toHaveProperty('cost'); // D-21: never an item attribute
    expect(
      Object.fromEntries(item.attributes.map((a: { name: string; value: unknown }) => [a.name, a.value])),
    ).toEqual({
      Brand: 'Samsung',
      'Warranty months': '6',
      Condition: 'New',
      Model: 'iPhone 12',
      'Screen type': 'OLED',
    });
    expect(item.conversions).toEqual([
      { uom: { id: units.ctn, code: 'ctn', name: 'Carton' }, factor: '12.000000' },
    ]);
    expect(item.reorder[0]).toMatchObject({ minQty: '40.000', reorderQty: '100.000' });
  });

  it('required attributes are enforced, with the names in the message', async () => {
    const res = await api('POST', '/api/items', {
      sku: 'SCR-LCD',
      name: 'LCD screen',
      categoryId: cat.screen,
      baseUomId: units.pcs,
      attributes: { [attr.brand]: 'X' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe('Required: Model, Screen type.');
  });

  it('wrong value types are refused per attribute', async () => {
    const res = await api('PATCH', `/api/items/${oled}`, {
      attributes: { [attr.screenType]: 'Plasma', [attr.warranty]: 'six' },
    });
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json().error.details.attributes).sort()).toEqual(
      [attr.screenType, attr.warranty].sort(),
    );
  });

  it('D-86: moving to Battery hides Model/Screen type, keeps shared values; moving back restores them', async () => {
    const moved = (await ok('PATCH', `/api/items/${oled}`, { categoryId: cat.battery })).item;
    expect(moved.attributes.map((a: { name: string; value: unknown }) => [a.name, a.value])).toEqual([
      ['Brand', 'Samsung'],
      ['Warranty months', '6'],
      ['Condition', 'New'],
    ]);
    const back = (await ok('PATCH', `/api/items/${oled}`, { categoryId: cat.screen })).item;
    expect(
      Object.fromEntries(back.attributes.map((a: { name: string; value: unknown }) => [a.name, a.value])),
    ).toMatchObject({
      Model: 'iPhone 12',
      'Screen type': 'OLED',
    });
  });

  it('moving into a category with an unfilled required attribute needs the value in the same request', async () => {
    const bolts = (await ok('POST', '/api/categories', { name: 'Fasteners', parentId: cat.hardware }))
      .category.id;
    const grade = (
      await ok('POST', `/api/categories/${bolts}/attributes`, {
        name: 'Grade',
        dataType: 'text',
        isRequired: true,
      })
    ).attribute.id;
    const refused = await api('PATCH', `/api/items/${oled}`, { categoryId: bolts });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toBe('Required: Grade.');
    const done = await ok('PATCH', `/api/items/${oled}`, {
      categoryId: bolts,
      attributes: { [grade]: '8.8' },
    });
    expect(done.item.attributes.map((a: { name: string }) => a.name)).toEqual(['Grade']);
    // the refused move changed nothing; this one is undone for the next tests
    await ok('PATCH', `/api/items/${oled}`, { categoryId: cat.screen });
  });

  it('an attribute name may not repeat on a root-to-leaf path (create and category move)', async () => {
    const dup = await api('POST', `/api/categories/${cat.screen}/attributes`, {
      name: 'brand',
      dataType: 'text',
    });
    expect(dup.statusCode).toBe(409);
    const above = await api('POST', `/api/categories/${cat.electronics}/attributes`, {
      name: 'Model',
      dataType: 'text',
    });
    expect(above.statusCode).toBe(409);
    // Hardware > Fasteners has "Grade"; give Hardware a "Brand" and try to move it under Electronics
    await ok('POST', `/api/categories/${cat.hardware}/attributes`, { name: 'Brand', dataType: 'text' });
    const move = await api('PATCH', `/api/categories/${cat.hardware}`, { parentId: cat.electronics });
    expect(move.statusCode).toBe(409);
  });

  it('a category cannot move under its own sub-category; sibling names are unique', async () => {
    const cyc = await api('PATCH', `/api/categories/${cat.electronics}`, { parentId: cat.screen });
    expect(cyc.statusCode).toBe(400);
    const sib = await api('POST', '/api/categories', { name: 'screen', parentId: cat.mobile });
    expect(sib.statusCode).toBe(409);
  });

  it('an attribute with values cannot be deleted; an unused one can', async () => {
    expect((await api('DELETE', `/api/attributes/${attr.model}`)).statusCode).toBe(409);
    const tmp = (
      await ok('POST', `/api/categories/${cat.battery}/attributes`, { name: 'Capacity', dataType: 'number' })
    ).attribute.id;
    expect((await api('DELETE', `/api/attributes/${tmp}`)).statusCode).toBe(204);
  });

  it('items list: search by name/SKU, filter by category including sub-categories', async () => {
    const bySku = (await ok('GET', '/api/items?q=oled-61')).items;
    expect(bySku.map((i: { id: string }) => i.id)).toEqual([oled]);
    const underElectronics = await ok('GET', `/api/items?categoryId=${cat.electronics}`);
    expect(underElectronics.total).toBe(1);
    const onlyDirect = await ok('GET', `/api/items?categoryId=${cat.electronics}&includeSubcategories=false`);
    expect(onlyDirect.total).toBe(0);
    // LIKE wildcards in the search text match literally
    expect((await ok('GET', '/api/items?q=%25')).total).toBe(0);
  });

  it('unit conversion rules: base unit cannot be an alternative; no duplicates; SKU unique', async () => {
    expect(
      (await api('PATCH', `/api/items/${oled}`, { conversions: [{ uomId: units.pcs, factor: '1' }] }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await api('PATCH', `/api/items/${oled}`, {
          conversions: [
            { uomId: units.box, factor: '2' },
            { uomId: units.box, factor: '3' },
          ],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await api('PATCH', `/api/items/${oled}`, { conversions: [{ uomId: units.box, factor: '0' }] }))
        .statusCode,
    ).toBe(400);
    const again = await api('POST', '/api/items', {
      sku: 'SCR-OLED-61',
      name: 'dup',
      categoryId: cat.hardware,
      baseUomId: units.pcs,
    });
    expect(again.statusCode).toBe(409);
  });

  it('money and quantities are strings; numbers are refused', async () => {
    expect((await api('PATCH', `/api/items/${oled}`, { defaultSalePrice: 2100 })).statusCode).toBe(400);
    expect((await api('PATCH', `/api/items/${oled}`, { defaultSalePrice: '2100.555' })).statusCode).toBe(400);
  });

  it('every change is audited', async () => {
    const { rows } = await env.platform
      .selectFrom('audit_log')
      .select(['action'])
      .where('tenant_id', '=', T.id)
      .where('entity_id', '=', oled)
      .execute()
      .then((r) => ({ rows: r }));
    expect(rows.filter((r) => r.action === 'item.create')).toHaveLength(1);
    expect(rows.filter((r) => r.action === 'item.update').length).toBeGreaterThan(3);
  });
});

describe('customer groups and group prices', () => {
  it('sets a group price on an item and shows it', async () => {
    const g = (await ok('POST', '/api/customer-groups', { name: 'Wholesale', discountPct: '10' })).group;
    expect(g.discountPct).toBe('10.00');
    const item = (await ok('GET', '/api/items?q=oled')).items[0];
    const upd = (
      await ok('PATCH', `/api/items/${item.id}`, { groupPrices: [{ groupId: g.id, price: '1890' }] })
    ).item;
    expect(upd.groupPrices).toEqual([{ group: { id: g.id, name: 'Wholesale' }, price: '1890.00' }]);
    const c = (
      await ok('POST', '/api/customers', {
        name: 'Kebede Hardware',
        groupId: g.id,
        creditLimit: '500000',
        paymentTermsDays: 30,
      })
    ).customer;
    expect(c).toMatchObject({
      group: { name: 'Wholesale' },
      creditLimit: '500000.00',
      customerType: 'wholesale',
    });
    expect((await api('POST', '/api/customer-groups', { name: 'wholesale' })).statusCode).toBe(409);
    expect((await api('POST', '/api/customer-groups', { name: 'X', discountPct: '101' })).statusCode).toBe(
      400,
    );
  });

  it('vendors: create, search, deactivate (hidden from the default list)', async () => {
    const v = (
      await ok('POST', '/api/vendors', { name: 'Shenzhen Parts Ltd', defaultCurrency: 'USD', email: '' })
    ).vendor;
    expect(v).toMatchObject({ defaultCurrency: 'USD', email: null, isActive: true });
    await ok('PATCH', `/api/vendors/${v.id}`, { isActive: false });
    expect((await ok('GET', '/api/vendors?q=shenzhen')).vendors).toHaveLength(0);
    expect((await ok('GET', '/api/vendors?q=shenzhen&includeInactive=true')).vendors).toHaveLength(1);
  });
});

describe('stores', () => {
  it('creates a store, refuses a duplicate code, keeps at least one active store', async () => {
    const bole = (
      await ok('POST', '/api/stores', { code: 'BOLE', name: 'Bole', responsibleUserId: T.admin.userId })
    ).store;
    expect(bole.responsibleUser).toMatchObject({ id: T.admin.userId });
    expect((await api('POST', '/api/stores', { code: 'BOLE', name: 'x' })).statusCode).toBe(409);
    await ok('PATCH', `/api/stores/${bole.id}`, { isActive: false });
    const last = await api('PATCH', `/api/stores/${mainStore}`, { isActive: false });
    expect(last.statusCode).toBe(409);
    await ok('PATCH', `/api/stores/${bole.id}`, { isActive: true });
  });
});

describe('tax (off by default, D-42)', () => {
  it('when off: no rates returned, none can be created, items cannot carry one; /api/me says off', async () => {
    expect((await ok('GET', '/api/me')).taxEnabled).toBe(false);
    expect(await ok('GET', '/api/tax-rates')).toEqual({ taxEnabled: false, rates: [] });
    expect(
      (await api('POST', '/api/tax-rates', { kind: 'vat', name: 'VAT', ratePct: '15' })).statusCode,
    ).toBe(400);
  });

  it('when on: the tenant enters its own rates and can attach one to an item', async () => {
    await ok('PATCH', '/api/settings/tax', { taxEnabled: true });
    const rate = (await ok('POST', '/api/tax-rates', { kind: 'vat', name: 'My VAT', ratePct: '7.5' })).rate;
    expect(rate.ratePct).toBe('7.5000');
    const item = (await ok('GET', '/api/items?q=oled')).items[0];
    const upd = (await ok('PATCH', `/api/items/${item.id}`, { taxRateId: rate.id })).item;
    expect(upd.taxRate).toMatchObject({ id: rate.id, name: 'My VAT' });
    await ok('PATCH', '/api/settings/tax', { taxEnabled: false });
    expect((await ok('GET', '/api/tax-rates')).rates).toEqual([]);
  });

  it('only settings.manage may switch tax or edit rates (Manager cannot)', async () => {
    const mgr = await addUser(env, T, 'manager');
    expect((await api('PATCH', '/api/settings/tax', { taxEnabled: true }, mgr.token)).statusCode).toBe(403);
  });
});

describe('default tax rates (D-126: VAT 15 %, withholding 3 %, copied when tax is turned on)', () => {
  type Rate = { id: string; kind: string; name: string; ratePct: string; isActive: boolean };
  const as = (t: TestTenant) => async (method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => {
    const res = await call(env.app, { method, url, host: t.host, token: t.admin.token, body });
    if (res.statusCode >= 300) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
    return res.json();
  };
  const brief = (rates: Rate[]) => rates.map((r) => [r.kind, r.name, r.ratePct, r.isActive]);

  it('turning tax on copies both defaults into the tenant (audited); off/on again adds no duplicates', async () => {
    const t = await newTenant(env);
    const go = as(t);
    const res = await go('PATCH', '/api/settings/tax', { taxEnabled: true });
    expect(res.addedRates).toEqual([
      { kind: 'vat', name: 'VAT 15%', ratePct: '15.0000' },
      { kind: 'withholding', name: 'Withholding 3%', ratePct: '3.0000' },
    ]);
    expect(brief((await go('GET', '/api/tax-rates')).rates)).toEqual([
      ['vat', 'VAT 15%', '15.0000', true],
      ['withholding', 'Withholding 3%', '3.0000', true],
    ]);
    const audit = await env.platform
      .selectFrom('audit_log')
      .select(['action', 'entity_id'])
      .where('tenant_id', '=', t.id)
      .where('action', '=', 'tax_rate.create_default')
      .execute();
    expect(audit).toHaveLength(2);

    await go('PATCH', '/api/settings/tax', { taxEnabled: false });
    expect((await go('PATCH', '/api/settings/tax', { taxEnabled: true })).addedRates).toEqual([]);
    // Saving other tax settings while on adds nothing either.
    expect((await go('PATCH', '/api/settings/tax', { withholdingAgent: true })).addedRates).toEqual([]);
    expect((await go('GET', '/api/tax-rates')).rates).toHaveLength(2);
  });

  it('the tenant may change or deactivate a default; it is not put back; other tenants are unaffected', async () => {
    const a = await newTenant(env);
    const b = await newTenant(env);
    const goA = as(a);
    const goB = as(b);
    await goA('PATCH', '/api/settings/tax', { taxEnabled: true });
    const [vat, wht] = (await goA('GET', '/api/tax-rates')).rates as Rate[];
    await goA('PATCH', `/api/tax-rates/${vat!.id}`, { ratePct: '10', name: 'VAT 10%' });
    await goA('PATCH', `/api/tax-rates/${wht!.id}`, { isActive: false });
    await goA('PATCH', '/api/settings/tax', { taxEnabled: false });
    expect((await goA('PATCH', '/api/settings/tax', { taxEnabled: true })).addedRates).toEqual([]);
    expect(brief((await goA('GET', '/api/tax-rates')).rates)).toEqual([
      ['vat', 'VAT 10%', '10.0000', true],
      ['withholding', 'Withholding 3%', '3.0000', false],
    ]);
    // B has tax off: no rates at all. Turning it on gives B the platform defaults, not A's edits.
    expect((await goB('GET', '/api/tax-rates')).rates).toEqual([]);
    await goB('PATCH', '/api/settings/tax', { taxEnabled: true });
    expect(brief((await goB('GET', '/api/tax-rates')).rates)).toEqual([
      ['vat', 'VAT 15%', '15.0000', true],
      ['withholding', 'Withholding 3%', '3.0000', true],
    ]);
  });

  it('a kind the tenant already has is skipped; a name clash with another rate is not an error', async () => {
    const t = await newTenant(env);
    const go = as(t);
    // Tax on before the defaults existed is simulated by a tenant that already owns rates of each kind.
    await env.platform
      .insertInto('tax_rate')
      .values([
        { tenant_id: t.id, kind: 'vat', name: 'Standard VAT', rate_pct: '15' },
        { tenant_id: t.id, kind: 'other', name: 'Withholding 3%', rate_pct: '1' },
      ])
      .execute();
    const res = await go('PATCH', '/api/settings/tax', { taxEnabled: true });
    expect(res.addedRates).toEqual([]);
    expect(brief((await go('GET', '/api/tax-rates')).rates)).toEqual([
      ['other', 'Withholding 3%', '1.0000', true],
      ['vat', 'Standard VAT', '15.0000', true],
    ]);
  });

  it('the app role can read the platform defaults but never change them', async () => {
    const t = await newTenant(env);
    await expect(
      withTenant(env.db, t.id, (trx) =>
        trx.updateTable('platform_tax_default').set({ rate_pct: '99' }).where('kind', '=', 'vat').execute(),
      ),
    ).rejects.toThrow(/permission denied/);
    const rows = await withTenant(env.db, t.id, (trx) =>
      trx.selectFrom('platform_tax_default').select(['kind', 'rate_pct']).orderBy('kind').execute(),
    );
    expect(rows).toEqual([
      { kind: 'vat', rate_pct: '15.0000' },
      { kind: 'withholding', rate_pct: '3.0000' },
    ]);
  });
});
