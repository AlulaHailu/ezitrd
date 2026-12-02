// Database-level tenant isolation. Automates db/tests/rls_smoke.sql and docs/05 §8 items 1, 2, 6 (DB part), 7, 10.
// Runs against a real PostgreSQL as the real ezitrd_app / ezitrd_platform logins. Never mocked.
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type pg from 'pg';
import { sql } from 'kysely';
import { createAppDb, withTenant, type AppDb, type PlatformDb } from '../src/index';
import { connectAs, seedTwoTenants, testDbs, type SeededTenant } from '../src/testing';

const database = inject('testDb');
let app: AppDb;
let platform: PlatformDb;
let a: SeededTenant;
let b: SeededTenant;
let tenantTables: string[]; // every public base table with a tenant_id column

/** Run fn inside a tenant transaction that is ALWAYS rolled back, so probes can never leave changes behind. */
class Rollback extends Error {}
async function probe<T>(tenantId: string, fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
  let out: T | undefined;
  try {
    await withTenant(app, tenantId, async (trx) => {
      out = await fn(trx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return out as T;
}

async function pgCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { code?: string }).code ?? `no code: ${(e as Error).message}`;
  }
  return 'no error';
}

beforeAll(async () => {
  ({ app, platform } = testDbs(database));
  ({ a, b } = await seedTwoTenants(platform));
  const { rows } = await sql<{ table_name: string }>`
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
    ORDER BY 1`.execute(platform);
  tenantTables = rows.map((r) => r.table_name);
});

afterAll(async () => {
  await app?.destroy();
  await platform?.destroy();
});

describe('§8.1 fail closed: no tenant context => zero rows everywhere', () => {
  it('finds the tenant tables', () => {
    expect(tenantTables.length).toBeGreaterThan(40);
    expect(tenantTables).toContain('auth_token');
  });

  it('every tenant table and the tenant table return 0 rows without app.tenant_id', async () => {
    const leaks: string[] = [];
    for (const t of [...tenantTables, 'tenant', 'v_stock_balance_mismatch']) {
      // Plain query on the app pool, outside withTenant: no context set.
      const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM ${sql.table(t)}`.execute(app);
      if (rows[0]!.n !== 0) leaks.push(`${t}=${rows[0]!.n}`);
    }
    expect(leaks).toEqual([]);
  });

  it('writes without context are rejected', async () => {
    expect(await pgCode(sql`INSERT INTO vendor (tenant_id, name) VALUES (${a.id}, 'x')`.execute(app))).toBe('42501');
  });
});

describe('§8.2 tenant A cannot see or touch tenant B rows, on every table', () => {
  it('B actually has data in the core tables (otherwise the checks below prove nothing)', async () => {
    const empty: string[] = [];
    for (const t of tenantTables) {
      const { rows } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM ${sql.table(t)} WHERE tenant_id = ${b.id}`.execute(platform);
      if (rows[0]!.n === 0) empty.push(t);
    }
    // Tables populated by the Phase 1 seed. Later phases extend seedTenant() and shrink the empty list.
    for (const t of ['app_user', 'role', 'role_permission', 'store', 'item', 'category', 'vendor', 'customer',
      'batch', 'stock_balance', 'stock_movement', 'audit_log', 'notification', 'user_session', 'auth_token',
      'tenant_setting', 'document_sequence', 'unit_of_measure', 'reminder_rule']) {
      expect(empty, `${t} should hold tenant B rows`).not.toContain(t);
    }
  });

  it('SELECT: inside A, each table shows exactly A rows', async () => {
    const wrong: string[] = [];
    for (const t of tenantTables) {
      const seen = await probe(a.id, async (trx) =>
        (await sql<{ all: number; foreign: number }>`
          SELECT count(*)::int AS all, count(*) FILTER (WHERE tenant_id <> ${a.id})::int AS foreign
          FROM ${sql.table(t)}`.execute(trx)).rows[0]!);
      const truth = (await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM ${sql.table(t)} WHERE tenant_id = ${a.id}`.execute(platform)).rows[0]!.n;
      if (seen.foreign !== 0 || seen.all !== truth) wrong.push(`${t}: saw ${seen.all} (${seen.foreign} foreign), truth ${truth}`);
    }
    expect(wrong).toEqual([]);
    const tenants = await probe(a.id, async (trx) => trx.selectFrom('tenant').select('id').execute());
    expect(tenants.map((t) => t.id)).toEqual([a.id]);
  });

  it('UPDATE and DELETE of B rows affect 0 rows (or are denied outright)', async () => {
    const wrong: string[] = [];
    for (const t of tenantTables) {
      for (const stmt of ['update', 'delete'] as const) {
        const q =
          stmt === 'update'
            ? sql`UPDATE ${sql.table(t)} SET tenant_id = tenant_id WHERE tenant_id = ${b.id}`
            : sql`DELETE FROM ${sql.table(t)} WHERE tenant_id = ${b.id}`;
        try {
          const n = await probe(a.id, async (trx) => Number((await q.execute(trx)).numAffectedRows ?? 0n));
          if (n !== 0) wrong.push(`${stmt} ${t}: ${n} rows`);
        } catch (e) {
          if ((e as { code?: string }).code !== '42501') wrong.push(`${stmt} ${t}: ${(e as Error).message}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    const n = await probe(a.id, async (trx) =>
      Number((await trx.updateTable('tenant').set({ company_name: 'hacked' }).where('id', '=', b.id).executeTakeFirst())
        .numUpdatedRows));
    expect(n).toBe(0);
  });

  it('INSERT claiming tenant B is rejected on every table', async () => {
    const accepted: string[] = [];
    for (const t of tenantTables) {
      const code = await pgCode(
        probe(a.id, async (trx) => sql`INSERT INTO ${sql.table(t)} (tenant_id) VALUES (${b.id})`.execute(trx)),
      );
      // 42501 = RLS WITH CHECK violation or no INSERT privilege. RLS is checked before NOT NULL constraints.
      if (code !== '42501') accepted.push(`${t}: ${code}`);
    }
    expect(accepted).toEqual([]);
  });

  it('composite FK stops A rows from referencing B parents', async () => {
    const code = await pgCode(
      probe(a.id, async (trx) => {
        const uom = await trx.selectFrom('unit_of_measure').select('id').where('code', '=', 'pcs').executeTakeFirstOrThrow();
        return trx
          .insertInto('item')
          .values({ tenant_id: a.id, sku: 'X-REF', name: 'cross ref', category_id: b.categoryId, base_uom_id: uom.id })
          .execute();
      }),
    );
    expect(code).toBe('23503'); // foreign_key_violation
  });
});

describe('§8.6 pooled connections never carry tenant context (DB level)', () => {
  it('interleaved A/B transactions on a pool of size 1 see only their own tenant', async () => {
    const tiny = createAppDb({ database, max: 1 });
    try {
      const run = (t: SeededTenant) =>
        withTenant(tiny, t.id, async (trx) => {
          const r = await sql<{ ctx: string; items: string[] }>`
            SELECT current_tenant_id()::text AS ctx, array_agg(id::text) AS items FROM item`.execute(trx);
          return { want: t, got: r.rows[0]! };
        });
      const results = await Promise.all(Array.from({ length: 40 }, (_, i) => run(i % 2 === 0 ? a : b)));
      for (const { want, got } of results) {
        expect(got.ctx).toBe(want.id);
        expect(got.items).toEqual([want.itemId]);
      }
      // After a failed transaction the connection goes back to the pool clean.
      await expect(withTenant(tiny, a.id, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
      const after = await sql<{ ctx: string | null; n: number }>`
        SELECT current_tenant_id()::text AS ctx, (SELECT count(*)::int FROM item) AS n`.execute(tiny);
      expect(after.rows[0]).toEqual({ ctx: null, n: 0 });
    } finally {
      await tiny.destroy();
    }
  });

  it('withTenant rejects a malformed tenant id before touching the database', async () => {
    await expect(withTenant(app, "x' OR 1=1 --", async () => 1)).rejects.toThrow('invalid tenant id');
  });
});

describe('ledger rules (from rls_smoke.sql)', () => {
  it('stock_movement and batch cannot be updated or deleted by the app', async () => {
    expect(await pgCode(probe(a.id, (trx) => sql`UPDATE stock_movement SET qty_delta = 999`.execute(trx)))).toBe('42501');
    expect(await pgCode(probe(a.id, (trx) => sql`DELETE FROM batch`.execute(trx)))).toBe('42501');
    expect(await pgCode(probe(a.id, (trx) => sql`UPDATE audit_log SET action = 'x'`.execute(trx)))).toBe('42501');
  });

  it('stock_balance cannot go negative', async () => {
    expect(await pgCode(probe(a.id, (trx) => sql`UPDATE stock_balance SET qty_on_hand = -1`.execute(trx)))).toBe('23514');
  });

  it('even a superuser cannot rewrite audit_log or stock_movement (trigger is the second wall)', async () => {
    const su = await connectAs('superuser', database);
    try {
      await su.query('BEGIN');
      const code = await pgCode(su.query('UPDATE audit_log SET action = $1', ['tampered']));
      await su.query('ROLLBACK');
      expect(code).toBe('23000'); // integrity_constraint_violation from forbid_mutation()
    } finally {
      await su.end();
    }
  });

  it('reconciliation view is empty for the seeded data', async () => {
    const rows = await probe(a.id, (trx) => sql`SELECT * FROM v_stock_balance_mismatch`.execute(trx));
    expect(rows.rows).toEqual([]);
  });

  it('document numbering is gapless across rollback', async () => {
    const first = await probe(a.id, async (trx) => {
      const r = await sql<{ n1: string; n2: string }>`SELECT next_doc_number('SAL') AS n1, next_doc_number('SAL') AS n2`.execute(trx);
      return r.rows[0]!;
    });
    expect(first).toEqual({ n1: 'SAL-0001', n2: 'SAL-0002' });
    const committed = await withTenant(app, a.id, async (trx) =>
      (await sql<{ n: string }>`SELECT next_doc_number('SAL') AS n`.execute(trx)).rows[0]!.n);
    expect(committed).toBe('SAL-0001');
  });
});

describe('pre-login tenant resolution', () => {
  it('resolve_tenant works without context and exposes only branding fields', async () => {
    const r = await sql<Record<string, unknown>>`SELECT * FROM resolve_tenant(${a.subdomain.toUpperCase()})`.execute(app);
    expect(r.rows).toHaveLength(1);
    expect(Object.keys(r.rows[0]!).sort()).toEqual(['brand_color', 'company_name', 'id', 'logo_path', 'status']);
    expect((await sql`SELECT * FROM resolve_tenant('does-not-exist')`.execute(app)).rows).toHaveLength(0);
  });

  it('closed tenants do not resolve', async () => {
    const tag = Date.now().toString(36);
    const id = crypto.randomUUID();
    await sql`INSERT INTO tenant (id, subdomain, company_name, status) VALUES (${id}, ${`closed-${tag}`}, 'Closed PLC', 'closed')`.execute(platform);
    expect((await sql`SELECT * FROM resolve_tenant(${`closed-${tag}`})`.execute(app)).rows).toHaveLength(0);
  });
});

// D-152: one address for every business. Before withTenant runs, the server learns the tenant from a verified
// secret (access token, refresh token, one-time token) or from the email being signed in. These functions are the
// only cross-tenant reads the app role can make; they return tenant ids (and branding for one id), nothing else.
describe('D-152 tenant lookups without a host', () => {
  const closedTenant = async () => {
    const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const id = crypto.randomUUID();
    await sql`INSERT INTO tenant (id, subdomain, company_name, status) VALUES (${id}, ${`closed-${tag}`}, 'Closed PLC', 'closed')`.execute(platform);
    const { rows } = await sql<{ r: string }>`SELECT provision_tenant_defaults(${id}::uuid) AS r`.execute(platform);
    const user = await sql<{ id: string }>`
      INSERT INTO app_user (tenant_id, email, full_name, password_hash, role_id)
      VALUES (${id}, 'owner@example.com', 'Closed owner', 'x', ${rows[0]!.r}) RETURNING id`.execute(platform);
    const uid = user.rows[0]!.id;
    await sql`INSERT INTO user_session (tenant_id, user_id, refresh_hash, family_id, expires_at)
              VALUES (${id}, ${uid}, ${`seed-${id}`}, gen_random_uuid(), now() + interval '1 day')`.execute(platform);
    await sql`INSERT INTO auth_token (tenant_id, user_id, purpose, token_hash, expires_at)
              VALUES (${id}, ${uid}, 'invite', ${`seed-${id}`}, now() + interval '1 day')`.execute(platform);
    return id;
  };

  it('resolve_tenant_by_id: branding + status + workspace code of one tenant, no context needed', async () => {
    const r = await sql<Record<string, unknown>>`SELECT * FROM resolve_tenant_by_id(${a.id})`.execute(app);
    expect(r.rows).toHaveLength(1);
    expect(Object.keys(r.rows[0]!).sort()).toEqual(['brand_color', 'company_name', 'id', 'logo_path', 'status', 'subdomain']);
    expect(r.rows[0]!.id).toBe(a.id);
    expect((await sql`SELECT * FROM resolve_tenant_by_id(${crypto.randomUUID()})`.execute(app)).rows).toHaveLength(0);
  });

  it('login_tenants: every non-closed tenant with an ACTIVE user of that email (case-insensitive), ids only', async () => {
    const closed = await closedTenant();
    const r = await sql<Record<string, unknown>>`SELECT * FROM login_tenants('OWNER@example.com')`.execute(app);
    expect(r.rows.every((row) => Object.keys(row).join() === 'tenant_id')).toBe(true);
    const ids = r.rows.map((row) => row.tenant_id);
    expect(ids).toContain(a.id);
    expect(ids).toContain(b.id);
    expect(ids).not.toContain(closed);
    expect((await sql`SELECT * FROM login_tenants('nobody@example.com')`.execute(app)).rows).toHaveLength(0);
    // The chosen business only.
    const chosen = (await sql<{ tenant_id: string }>`SELECT * FROM login_tenants('owner@example.com', ${b.id}::uuid)`.execute(app)).rows;
    expect(chosen.map((row) => row.tenant_id)).toEqual([b.id]);

    // A deactivated user does not make its tenant a candidate.
    await sql`UPDATE app_user SET is_active = false WHERE tenant_id = ${b.id} AND id = ${b.adminUserId}`.execute(platform);
    try {
      const after = (await sql<{ tenant_id: string }>`SELECT * FROM login_tenants('owner@example.com')`.execute(app)).rows;
      expect(after.map((row) => row.tenant_id)).not.toContain(b.id);
    } finally {
      await sql`UPDATE app_user SET is_active = true WHERE tenant_id = ${b.id} AND id = ${b.adminUserId}`.execute(platform);
    }
  });

  it('session_tenant: the tenant of a refresh-token hash; unknown or closed -> null', async () => {
    const closed = await closedTenant();
    const one = async (hash: string) =>
      (await sql<{ t: string | null }>`SELECT session_tenant(${hash}) AS t`.execute(app)).rows[0]!.t;
    expect(await one(`seed-${a.id}`)).toBe(a.id);
    expect(await one(`seed-${b.id}`)).toBe(b.id);
    expect(await one('no-such-hash')).toBeNull();
    expect(await one(`seed-${closed}`)).toBeNull();
  });

  it('auth_token_tenant: the tenant of a one-time token hash for that purpose only; closed -> null', async () => {
    const closed = await closedTenant();
    const one = async (hash: string, purpose: string) =>
      (await sql<{ t: string | null }>`SELECT auth_token_tenant(${hash}, ${purpose}) AS t`.execute(app)).rows[0]!.t;
    expect(await one(`seed-${a.id}`, 'reset')).toBe(a.id);
    expect(await one(`seed-${a.id}`, 'invite')).toBeNull(); // the seed token is a reset token
    expect(await one('no-such-hash', 'reset')).toBeNull();
    expect(await one(`seed-${closed}`, 'invite')).toBeNull();
  });

  it('the lookups set no tenant context: the app still sees nothing afterwards', async () => {
    await sql`SELECT * FROM login_tenants('owner@example.com')`.execute(app);
    const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM app_user`.execute(app);
    expect(rows[0]!.n).toBe(0);
  });

  it('only ezitrd_app and ezitrd_platform may call them (not PUBLIC)', async () => {
    const { rows } = await sql<{ fn: string; public_can: boolean; app_can: boolean }>`
      SELECT p.proname AS fn,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_can,
             has_function_privilege('ezitrd_app', p.oid, 'EXECUTE') AS app_can
      FROM pg_proc p
      WHERE p.proname IN ('resolve_tenant_by_id', 'login_tenants', 'session_tenant', 'auth_token_tenant')
      ORDER BY 1`.execute(platform);
    expect(rows.map((r) => r.fn)).toEqual(['auth_token_tenant', 'login_tenants', 'resolve_tenant_by_id', 'session_tenant']);
    expect(rows.every((r) => r.app_can && !r.public_can)).toBe(true);
  });
});

describe('§8.10 privilege limits', () => {
  let appClient: pg.Client;
  let platformClient: pg.Client;
  beforeAll(async () => {
    appClient = await connectAs('app', database);
    platformClient = await connectAs('platform', database);
  });
  afterAll(async () => {
    await appClient?.end();
    await platformClient?.end();
  });

  const appDenied: [string, string][] = [
    ['read platform_admin', 'SELECT 1 FROM platform_admin'],
    ['read pending_signup', 'SELECT 1 FROM pending_signup'],
    ['read signup_attempt', 'SELECT 1 FROM signup_attempt'],
    ['create a tenant', `INSERT INTO tenant (subdomain, company_name) VALUES ('evil-co', 'Evil')`],
    ['change tenant status', `UPDATE tenant SET status = 'active'`],
    ['change trial end', `UPDATE tenant SET trial_ends_at = now()`],
    ['flip allow_negative_stock (Q18)', `UPDATE tenant SET allow_negative_stock = true`],
    ['write plan', `INSERT INTO plan (code, name) VALUES ('x', 'x')`],
    ['write reserved_subdomain', `INSERT INTO reserved_subdomain (name) VALUES ('zzz')`],
    ['write subscription', `UPDATE subscription SET status = 'active'`],
    ['delete app_user (deactivate instead)', 'DELETE FROM app_user'],
    ['delete audit_log', 'DELETE FROM audit_log'],
    ['update stock_movement', 'UPDATE stock_movement SET qty_delta = 0'],
    ['delete batch', 'DELETE FROM batch'],
    ['read migration bookkeeping', 'SELECT 1 FROM ezitrd_meta.schema_migrations'],
    ['provision tenants', `SELECT provision_tenant_defaults('${'00000000-0000-4000-8000-000000000000'}')`],
    ['apply RLS helper', `SELECT apply_tenant_rls('public.item')`],
    ['create tables', 'CREATE TABLE public.sneaky (id int)'],
  ];
  it.each(appDenied)('ezitrd_app cannot %s', async (_label, statement) => {
    expect(await pgCode(appClient.query(statement))).toBe('42501');
  });

  it.each([
    ['update stock_movement', 'UPDATE stock_movement SET qty_delta = 0'],
    ['delete batch', 'DELETE FROM batch'],
    ['update audit_log', `UPDATE audit_log SET action = 'x'`],
    ['read migration bookkeeping', 'SELECT 1 FROM ezitrd_meta.schema_migrations'],
  ])('ezitrd_platform cannot %s', async (_label, statement) => {
    expect(await pgCode(platformClient.query(statement))).toBe('42501');
  });

  it('roles have the documented attributes', async () => {
    const { rows } = await platformClient.query(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname LIKE 'ezitrd\\_%' ORDER BY 1`);
    expect(rows).toEqual([
      { rolname: 'ezitrd_app', rolsuper: false, rolbypassrls: false },
      { rolname: 'ezitrd_migrator', rolsuper: false, rolbypassrls: false },
      // D-150: no BYPASSRLS anywhere. Managed PostgreSQL (AletCloud) cannot create such a role; the platform role
      // reaches every tenant through the platform_access policy instead.
      { rolname: 'ezitrd_platform', rolsuper: false, rolbypassrls: false },
    ]);
  });
});

describe('D-150 platform access by policy, not BYPASSRLS', () => {
  let m: pg.Client;
  beforeAll(async () => {
    m = await connectAs('migrator', database);
  });
  afterAll(async () => {
    await m?.end();
  });

  it('the platform role sees both tenants on every tenant table that holds rows for both, and the tenant table', async () => {
    const missing: string[] = [];
    for (const t of [...tenantTables, 'tenant']) {
      const col = t === 'tenant' ? 'id' : 'tenant_id';
      // Ground truth on a superuser connection (superusers skip RLS).
      const su = await connectAs('superuser', database);
      let truth: number;
      try {
        truth = (await su.query(
          `SELECT count(DISTINCT ${col})::int AS n FROM public.${t} WHERE ${col} IN ($1, $2)`, [a.id, b.id])).rows[0].n;
      } finally {
        await su.end();
      }
      const { rows } = await sql<{ n: number }>`
        SELECT count(DISTINCT ${sql.ref(col)})::int AS n FROM ${sql.table(t)}
        WHERE ${sql.ref(col)} IN (${a.id}, ${b.id})`.execute(platform);
      if (rows[0]!.n !== truth) missing.push(`${t}: platform sees ${rows[0]!.n} of ${truth} tenants`);
    }
    expect(missing).toEqual([]);
  });

  it('ezitrd_app has no privileges of the platform or migrator role (it would inherit the all-tenant policy)', async () => {
    const { rows } = await m.query(`
      SELECT pg_has_role('ezitrd_app', 'ezitrd_platform', 'MEMBER') AS platform,
             pg_has_role('ezitrd_app', 'ezitrd_migrator', 'MEMBER') AS migrator`);
    expect(rows[0]).toEqual({ platform: false, migrator: false });
  });

  it('every policy is tenant_isolation (for everyone) or platform_access (for ezitrd_platform only)', async () => {
    const { rows } = await m.query(`
      SELECT tablename, policyname, roles::text AS roles, permissive, qual, with_check
      FROM pg_policies WHERE schemaname = 'public'
        AND NOT (policyname = 'tenant_isolation' AND roles = '{public}')
        AND NOT (policyname = 'platform_access' AND roles = '{ezitrd_platform}' AND permissive = 'PERMISSIVE'
                 AND qual = 'true' AND with_check = 'true')`);
    expect(rows).toEqual([]);
  });

  // Each case breaks the rule inside a transaction that is rolled back; assert_rls_coverage() must refuse it.
  it.each([
    ['a tenant table with only the tenant policy',
      `CREATE TABLE public.half_rls (tenant_id uuid NOT NULL, id uuid PRIMARY KEY);
       ALTER TABLE public.half_rls ENABLE ROW LEVEL SECURITY; ALTER TABLE public.half_rls FORCE ROW LEVEL SECURITY;
       CREATE POLICY tenant_isolation ON public.half_rls USING (tenant_id = current_tenant_id())`],
    ['the tenant table without platform_access', 'DROP POLICY platform_access ON tenant'],
    ['platform_access widened to everyone',
      `DROP POLICY platform_access ON item;
       CREATE POLICY platform_access ON item USING (true) WITH CHECK (true)`],
    ['an extra policy', `CREATE POLICY sneaky ON item FOR SELECT USING (true)`],
  ])('assert_rls_coverage() refuses %s', async (_label, ddl) => {
    await m.query('BEGIN');
    try {
      await m.query(ddl);
      const err = await m.query('SELECT assert_rls_coverage()').then(() => null, (e: Error) => e.message);
      expect(err).toMatch(/RLS coverage failure/);
    } finally {
      await m.query('ROLLBACK');
    }
  });

  it('assert_rls_coverage() refuses when ezitrd_app is made a member of the platform role', async () => {
    const su = await connectAs('superuser', database);
    try {
      await su.query('BEGIN');
      await su.query('GRANT ezitrd_platform TO ezitrd_app');
      const err = await su.query('SELECT assert_rls_coverage()').then(() => null, (e: Error) => e.message);
      expect(err).toMatch(/RLS coverage failure/);
    } finally {
      await su.query('ROLLBACK');
      await su.end();
    }
  });

  it('apply_tenant_rls() gives a new table both policies, so coverage passes', async () => {
    await m.query('BEGIN');
    try {
      await m.query('CREATE TABLE public.new_tenant_thing (tenant_id uuid NOT NULL, id uuid PRIMARY KEY)');
      await m.query(`SELECT apply_tenant_rls('public.new_tenant_thing')`);
      await m.query('SELECT assert_rls_coverage()');
      const { rows } = await m.query(
        `SELECT policyname FROM pg_policies WHERE tablename = 'new_tenant_thing' ORDER BY 1`);
      expect(rows.map((r) => r.policyname)).toEqual(['platform_access', 'tenant_isolation']);
    } finally {
      await m.query('ROLLBACK');
    }
  });
});

describe('§8.7 assert_rls_coverage()', () => {
  it('passes on the migrated schema', async () => {
    const m = await connectAs('migrator', database);
    try {
      await m.query('SELECT assert_rls_coverage()');
    } finally {
      await m.end();
    }
  });

  it('fails when a migration adds a tenant table without RLS, or an unlisted table', async () => {
    const m = await connectAs('migrator', database);
    try {
      for (const ddl of [
        'CREATE TABLE public.forgot_rls (tenant_id uuid NOT NULL, id uuid PRIMARY KEY)',
        'CREATE TABLE public.no_tenant_col (id uuid PRIMARY KEY)',
      ]) {
        await m.query('BEGIN');
        await m.query(ddl);
        const err = await m.query('SELECT assert_rls_coverage()').then(() => null, (e: Error) => e.message);
        await m.query('ROLLBACK');
        expect(err).toMatch(/RLS coverage failure/);
      }
    } finally {
      await m.end();
    }
  });
});
