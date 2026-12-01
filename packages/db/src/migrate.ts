// Plain-SQL migration runner. Deliberately small so it can be read in one sitting.
//
//   bootstrap(db)  as SUPERUSER (or a managed database's admin login, D-150): create the database if missing,
//                  run 0000 (roles + extensions),
//                  set the three role passwords from env, create the ezitrd_meta bookkeeping schema.
//   migrate(db)    as ezitrd_migrator: apply every not-yet-applied db/migrations/NNNN_*.sql (except 0000)
//                  in filename order, each in ONE transaction; re-run seeds; then assert_rls_coverage().
//   lintRls(db)    SELECT assert_rls_coverage();
//
// Bookkeeping lives in schema ezitrd_meta (NOT public): 0007 grants the app role rights on "ALL TABLES IN
// SCHEMA public", so a bookkeeping table in public would become writable by the app.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { connectionConfig, REPO_ROOT, requireEnv } from './env';

export const MIGRATIONS_DIR = join(REPO_ROOT, 'db', 'migrations');
export const SEED_FILES = [join(REPO_ROOT, 'db', 'seed', 'reserved_subdomains.sql')];
const BOOTSTRAP_FILE = '0000_roles_and_extensions.sql';
const DB_NAME = /^[a-z][a-z0-9_]{0,62}$/;

type Log = (msg: string) => void;
const quiet: Log = () => {};

function assertDbName(name: string): void {
  if (!DB_NAME.test(name)) throw new Error(`invalid database name: ${name}`);
}

/** Read a SQL file with line endings normalised, so the checksum is the same on Windows and Linux. */
function readSql(path: string): string {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

function checksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

export function listMigrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
}

async function withClient<T>(config: pg.ClientConfig, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(config);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function bootstrap(database: string, log: Log = quiet): Promise<void> {
  assertDbName(database);

  // 1. Create the database if it does not exist (CREATE DATABASE cannot run inside a transaction or take
  //    parameters). Try the database itself first: a managed database (AletCloud, D-150) already exists, and its
  //    admin login may neither create databases nor connect to `postgres`.
  const exists = await withClient(connectionConfig('superuser', database), async () => true).catch((e: unknown) => {
    if ((e as { code?: string }).code === '3D000') return false; // invalid_catalog_name: no such database
    throw e;
  });
  if (!exists) {
    await withClient(connectionConfig('superuser', 'postgres'), async (c) => {
      await c.query(`CREATE DATABASE ${database}`);
      log(`created database ${database}`);
    });
  }

  // 2. Roles, extensions, schema grants (0000). Roles are cluster-wide; grants are per database,
  //    so 0000 runs for every database. It is idempotent.
  await withClient(connectionConfig('superuser', database), async (c) => {
    const sql = readSql(join(MIGRATIONS_DIR, BOOTSTRAP_FILE));
    await c.query(sql);

    // Replace the placeholder passwords from 0000 with real ones from env.
    for (const [role, envName] of [
      ['ezitrd_migrator', 'EZITRD_MIGRATOR_PASSWORD'],
      ['ezitrd_app', 'EZITRD_APP_PASSWORD'],
      ['ezitrd_platform', 'EZITRD_PLATFORM_PASSWORD'],
    ] as const) {
      const quoted = (await c.query('SELECT quote_literal($1) AS q', [requireEnv(envName)])).rows[0].q as string;
      await c.query(`ALTER ROLE ${role} PASSWORD ${quoted}`);
    }

    // 3. Bookkeeping schema, owned by the migrator; app and platform get no access to it.
    await c.query(`
      CREATE SCHEMA IF NOT EXISTS ezitrd_meta AUTHORIZATION ezitrd_migrator;
      REVOKE ALL ON SCHEMA ezitrd_meta FROM PUBLIC;
      SET ROLE ezitrd_migrator;
      CREATE TABLE IF NOT EXISTS ezitrd_meta.schema_migrations (
        filename   text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      RESET ROLE;
    `);
    await c.query(
      `INSERT INTO ezitrd_meta.schema_migrations (filename, checksum) VALUES ($1, $2)
       ON CONFLICT (filename) DO NOTHING`,
      [BOOTSTRAP_FILE, checksum(sql)],
    );
  });
  log(`bootstrapped ${database}`);
}

export async function migrate(database: string, log: Log = quiet): Promise<string[]> {
  assertDbName(database);
  return withClient(connectionConfig('migrator', database), async (c) => {
    const applied = new Map<string, string>(
      (await c.query('SELECT filename, checksum FROM ezitrd_meta.schema_migrations')).rows.map((r) => [
        r.filename as string,
        r.checksum as string,
      ]),
    );
    const newlyApplied: string[] = [];

    for (const file of listMigrationFiles()) {
      const sql = readSql(join(MIGRATIONS_DIR, file));
      const sum = checksum(sql);
      const previous = applied.get(file);
      if (previous !== undefined) {
        if (previous !== sum && file !== BOOTSTRAP_FILE) {
          throw new Error(`migration ${file} was edited after it was applied. Migrations are forward-only: add a new file.`);
        }
        continue;
      }
      if (file === BOOTSTRAP_FILE) {
        throw new Error('0000 has not been applied. Run `pnpm db:bootstrap` first.');
      }
      await c.query('BEGIN');
      try {
        await c.query(sql);
        await c.query('RESET ROLE');
        await c.query('INSERT INTO ezitrd_meta.schema_migrations (filename, checksum) VALUES ($1, $2)', [file, sum]);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`migration ${file} failed: ${(e as Error).message}`, { cause: e });
      }
      newlyApplied.push(file);
      log(`applied ${file}`);
    }

    // Seeds are idempotent (ON CONFLICT DO NOTHING) and re-run every time.
    for (const seed of SEED_FILES) await c.query(readSql(seed));

    await c.query('SELECT assert_rls_coverage()');
    log('assert_rls_coverage() passed');
    return newlyApplied;
  });
}

export async function lintRls(database: string): Promise<void> {
  assertDbName(database);
  await withClient(connectionConfig('migrator', database), async (c) => {
    await c.query('SELECT assert_rls_coverage()');
  });
}

/** Drop a database (used for throwaway test databases). FORCE disconnects other sessions (PG 13+). */
export async function dropDatabase(database: string): Promise<void> {
  assertDbName(database);
  await withClient(connectionConfig('superuser', 'postgres'), async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  });
}
