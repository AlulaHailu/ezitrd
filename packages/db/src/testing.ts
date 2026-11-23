// Test helpers: throwaway databases on a REAL PostgreSQL (never mocked; RLS must be tested for real).
// Locally this is the developer's PostgreSQL server (PG 18 on the owner's PC); in CI it is PostgreSQL 16.
// Each test run creates ezitrd_test_<time>_<random>, runs bootstrap + all migrations, and drops it at the end.
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { sql } from 'kysely';
import { connectionConfig, type DbRole } from './env';
import { bootstrap, dropDatabase, migrate } from './migrate';
import { createAppDb, createPlatformDb, type AppDb, type PlatformDb } from './pools';
import { withPlatform } from './with-tenant';

// Tests read the throwaway database name with inject('testDb') (set by packages/db/test/global-setup.ts).
declare module 'vitest' {
  export interface ProvidedContext {
    testDb: string;
  }
}

const PREFIX = 'ezitrd_test_';
const STALE_MS = 60 * 60 * 1000; // leftovers from crashed runs older than 1 hour are dropped

export async function createTestDatabase(): Promise<string> {
  await dropStaleTestDatabases();
  const name = `${PREFIX}${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
  await bootstrap(name);
  await migrate(name);
  return name;
}

export async function dropTestDatabase(name: string): Promise<void> {
  if (!name.startsWith(PREFIX)) throw new Error(`refusing to drop non-test database ${name}`);
  await dropDatabase(name);
}

async function dropStaleTestDatabases(): Promise<void> {
  const c = new pg.Client(connectionConfig('superuser', 'postgres'));
  await c.connect();
  try {
    const { rows } = await c.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datname LIKE 'ezitrd\\_test\\_%'`,
    );
    for (const { datname } of rows) {
      const stamp = parseInt(datname.slice(PREFIX.length).split('_')[0] ?? '', 36);
      if (Number.isFinite(stamp) && Date.now() - stamp > STALE_MS) {
        await c.query(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`);
      }
    }
  } finally {
    await c.end();
  }
}

/** A plain pg client connected as a given role (for privilege tests and superuser-only checks). */
export async function connectAs(role: DbRole, database: string): Promise<pg.Client> {
  const c = new pg.Client(connectionConfig(role, database));
  await c.connect();
  return c;
}

export function testDbs(database: string, appPoolMax = 4): { app: AppDb; platform: PlatformDb } {
  return { app: createAppDb({ database, max: appPoolMax }), platform: createPlatformDb({ database, max: 2 }) };
}

// ---------------------------------------------------------------------------
// Two tenants with deliberately OVERLAPPING data: same admin email, same SKU, same store code.
// ---------------------------------------------------------------------------

export interface SeededTenant {
  id: string;
  subdomain: string;
  adminRoleId: string;
  adminUserId: string;
  itemId: string;
  categoryId: string;
  storeId: string;
  batchId: string;
}

/** Seeds two fresh tenants with random ids, so test files never collide even on a shared database. */
export async function seedTwoTenants(platform: PlatformDb): Promise<{ a: SeededTenant; b: SeededTenant }> {
  const tag = randomBytes(3).toString("hex");
  const a = await seedTenant(platform, randomUUID(), `ta-${tag}`, "Tenant A Trading PLC");
  const b = await seedTenant(platform, randomUUID(), `tb-${tag}`, "Tenant B Wholesale PLC");
  return { a, b };
}

export async function seedTenant(
  platform: PlatformDb,
  id: string,
  subdomain: string,
  companyName: string,
): Promise<SeededTenant> {
  return withPlatform(platform, async (trx) => {
    await trx.insertInto('tenant').values({ id, subdomain, company_name: companyName }).execute();
    const { rows } = await sql<{ r: string }>`SELECT provision_tenant_defaults(${id}::uuid) AS r`.execute(trx);
    const adminRoleId = rows[0]!.r;

    const user = await trx
      .insertInto('app_user')
      .values({ tenant_id: id, email: 'owner@example.com', full_name: 'Owner', password_hash: 'x', role_id: adminRoleId })
      .returning('id')
      .executeTakeFirstOrThrow();

    const store = await trx
      .selectFrom('store')
      .select('id')
      .where('tenant_id', '=', id)
      .where('code', '=', 'MAIN')
      .executeTakeFirstOrThrow();
    const uom = await trx
      .selectFrom('unit_of_measure')
      .select('id')
      .where('tenant_id', '=', id)
      .where('code', '=', 'pcs')
      .executeTakeFirstOrThrow();

    const category = await trx
      .insertInto('category')
      .values({ tenant_id: id, name: 'Electronics' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const item = await trx
      .insertInto('item')
      .values({ tenant_id: id, sku: 'SKU-1', name: `${companyName} item`, category_id: category.id, base_uom_id: uom.id })
      .returning('id')
      .executeTakeFirstOrThrow();

    await trx.insertInto('vendor').values({ tenant_id: id, name: 'Shared Vendor Name' }).execute();

    // One batch with balance and movement so stock tables hold rows for both tenants.
    // (Test fixture only. Real stock changes go through packages/stock-engine, from Phase 3.)
    const batch = await trx
      .insertInto('batch')
      .values({
        tenant_id: id, batch_no: 'SEED-0001', item_id: item.id, store_id: store.id, source_type: 'opening',
        received_date: '2026-11-01', qty_received: '10.000', unit_cost: '55.0000',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('stock_balance')
      .values({ tenant_id: id, store_id: store.id, batch_id: batch.id, item_id: item.id, qty_on_hand: '10.000' })
      .execute();
    await trx
      .insertInto('stock_movement')
      .values({
        tenant_id: id, movement_date: '2026-11-01', movement_type: 'opening', item_id: item.id, store_id: store.id,
        batch_id: batch.id, qty_delta: '10.000', unit_cost: '55.0000', doc_type: 'adjustment',
        doc_id: sql<string>`gen_random_uuid()`,
      })
      .execute();

    await trx.insertInto('audit_log').values({ tenant_id: id, action: 'test.seed' }).execute();
    await trx
      .insertInto('notification')
      .values({ tenant_id: id, kind: 'test', title: 'Seed notification', dedupe_key: 'seed' })
      .execute();
    await trx.insertInto('tenant_setting').values({ tenant_id: id, key: 'seed', value: JSON.stringify({ on: true }) }).execute();
    await trx
      .insertInto('user_session')
      .values({
        tenant_id: id, user_id: user.id, refresh_hash: `seed-${id}`, family_id: sql<string>`gen_random_uuid()`,
        expires_at: sql<Date>`now() + interval '1 day'`,
      })
      .execute();
    await trx
      .insertInto('auth_token')
      .values({
        tenant_id: id, user_id: user.id, purpose: 'reset', token_hash: `seed-${id}`,
        expires_at: sql<Date>`now() + interval '30 minutes'`,
      })
      .execute();

    return {
      id, subdomain, adminRoleId, adminUserId: user.id, itemId: item.id, categoryId: category.id,
      storeId: store.id, batchId: batch.id,
    };
  });
}
