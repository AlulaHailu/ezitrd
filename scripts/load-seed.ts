// B6: a throwaway database with realistic data for scripts/load-check.mjs. LOCAL ONLY (needs the PG superuser).
//
//   pnpm exec tsx scripts/load-seed.ts [--tenants 2] [--items 500] [--customers 50] [--sales 300]
//
// Creates ezitrd_test_<...> (bootstrap + all migrations, like the test suites), then per tenant (load1, load2, ...):
// the Admin accepts the invite (password below), a category tree, items by CSV import, a second store, opening
// stock for every item in both stores, customers by CSV import, and posted cash sales. Everything goes through the
// real API handler, so the data is exactly what the screens would create. Prints the database name and the
// load-check command on the last lines. Drop it afterwards: pnpm exec tsx e2e/support/db.ts drop <name>
import { parseArgs } from 'node:util';
import { createTestDatabase } from '../packages/db/src/testing';
import { Passwords } from '../packages/api/src/auth/crypto';
import { loadConfig } from '../packages/api/src/config';
import { createHandler } from '../packages/api/src/http/handle';
import { createAppDb } from '../packages/db/src/index';
import { createTenant, openPlatformDb } from '../packages/api/src/platform/tenants';
import { MemoryMailer } from '../packages/api/src/services/mail';

try {
  process.loadEnvFile('.env');
} catch {
  /* real environment variables */
}

const { values: a } = parseArgs({
  options: {
    tenants: { type: 'string', default: '2' },
    items: { type: 'string', default: '500' },
    customers: { type: 'string', default: '50' },
    sales: { type: 'string', default: '300' },
  },
});
const EMAIL = 'owner@example.com';
const PASSWORD = 'load-check password 1';
const today = new Date().toISOString().slice(0, 10);

const database = await createTestDatabase();
const config = loadConfig({ PG_DATABASE: database, MAIL_TRANSPORT: 'console' });
const platform = openPlatformDb(config);
const db = createAppDb({ database, max: 4 });
const mailer = new MemoryMailer();
const app = createHandler({ config, db, mailer, passwords: new Passwords(config.argon2) });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api(method: string, url: string, token?: string, body?: unknown): Promise<any> {
  const headers = new Headers({ 'x-forwarded-for': '10.9.9.9' }); // D-152: no Host; the token names the business
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (body !== undefined) headers.set('content-type', 'application/json');
  const res = await app(
    new Request(`http://localhost${url}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  if (res.status >= 400) throw new Error(`${method} ${url} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const tenants: string[] = []; // business names
for (let t = 1; t <= Number(a.tenants); t++) {
  const subdomain = `load${t}`;
  const created = await createTenant(platform, config, {
    subdomain,
    companyName: `Load Test ${t} PLC`,
    adminEmail: EMAIL,
    adminName: 'Owner',
  });
  const token0 = new URL(created.inviteLink).searchParams.get('token');
  await api('POST', '/api/auth/accept-invite', undefined, { token: token0, password: PASSWORD });
  // Every load tenant has the same Admin email (D-152): name the business at sign-in.
  const token = (
    await api('POST', '/api/auth/login', undefined, {
      email: EMAIL,
      password: PASSWORD,
      workspaceId: created.tenantId,
    })
  ).accessToken as string;

  // Category tree: 5 top categories x 4 subcategories.
  const leaves: string[] = [];
  for (const top of ['Electronics', 'Hardware', 'Textiles', 'Food', 'Stationery']) {
    const parent = (await api('POST', '/api/categories', token, { name: top })).category.id;
    for (const sub of ['A', 'B', 'C', 'D']) {
      await api('POST', '/api/categories', token, { name: `${top} ${sub}`, parentId: parent });
      leaves.push(`${top} > ${top} ${sub}`);
    }
  }

  const itemCsv = ['sku,name,category,base_unit,default_price'];
  for (let i = 1; i <= Number(a.items); i++)
    itemCsv.push(
      `SKU-${String(i).padStart(5, '0')},Item ${i},${leaves[i % leaves.length]},pcs,${100 + (i % 900)}.00`,
    );
  await api('POST', '/api/import/items', token, { csv: itemCsv.join('\n'), dryRun: false });

  const custCsv = ['name,phone'];
  for (let i = 1; i <= Number(a.customers); i++) custCsv.push(`Customer ${i},09${String(10000000 + i)}`);
  await api('POST', '/api/import/customers', token, { csv: custCsv.join('\n'), dryRun: false });

  await api('POST', '/api/stores', token, { code: 'S2', name: 'Second store' });
  const stores = (await api('GET', '/api/stores', token)).stores as { id: string }[];
  const items = (await api('GET', `/api/items?limit=500`, token)).items as { id: string }[];
  // The list stops at 500 per page; page through for larger seeds.
  for (let off = 500; items.length === off; off += 500)
    items.push(...(await api('GET', `/api/items?limit=500&offset=${off}`, token)).items);

  // Opening stock: every item in every store, 100 pieces, in documents of at most 250 lines.
  for (const store of stores) {
    for (let i = 0; i < items.length; i += 250) {
      const lines = items.slice(i, i + 250).map((it, k) => ({
        itemId: it.id,
        qtyDelta: '100',
        unitCost: `${60 + ((i + k) % 700)}.0000`,
      }));
      const adj = (
        await api('POST', '/api/adjustments', token, {
          storeId: store.id,
          adjustmentDate: today,
          reason: 'opening',
          lines,
        })
      ).adjustment.id;
      await api('POST', `/api/adjustments/${adj}/post`, token, {});
    }
  }

  const customers = (await api('GET', '/api/customers?limit=500', token)).customers as { id: string }[];
  for (let s = 0; s < Number(a.sales); s++) {
    const sale = (
      await api('POST', '/api/sales', token, {
        customerId: customers[s % customers.length]!.id,
        storeId: stores[s % stores.length]!.id,
        saleDate: today,
        paymentType: 'cash',
        lines: [0, 1, 2].map((k) => ({ itemId: items[(s * 3 + k) % items.length]!.id, qty: '1' })),
      })
    ).sale.id;
    await api('POST', `/api/sales/${sale}/post`, token, {});
  }
  tenants.push(`Load Test ${t} PLC`);
  console.log(
    `seeded ${subdomain}: ${items.length} items, ${stores.length} stores, ${customers.length} customers, ${a.sales} sales`,
  );
}

await db.destroy();
await platform.destroy();
console.log(`database ${database}`);
console.log(
  `node scripts/load-check.mjs --url http://127.0.0.1:<port> --tenants "${tenants.join(',')}" --email ${EMAIL} --password '${PASSWORD}'`,
);
