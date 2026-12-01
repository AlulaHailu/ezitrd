// B3: backups and the restore drill.
//
// pnpm db:backup                 pg_dump (custom format) of PG_DATABASE into BACKUP_DIR, plus a manifest
//                                (row count of every table, last migration, sha256 of the dump); keeps the newest
//                                BACKUP_KEEP dumps (default 14).
// pnpm db:restore-drill <file>   restores a dump into a NEW throwaway database and proves it is usable: checksum,
//                                same row counts as the manifest, same last migration, assert_rls_coverage(),
//                                no stock mismatch, and the app role still sees nothing without a tenant
//                                (fail-closed). Drops the throwaway database unless --keep.
//
// The backup runs as ezitrd_migrator (D-150): it owns every object and, as a member of ezitrd_platform, sees every
// tenant's rows through the platform_access policy. pg_dump gets --enable-row-security, because without it pg_dump
// refuses tables with row-level security unless it runs as a superuser or a BYPASSRLS role, and a managed database
// (AletCloud) offers neither. The restore drill creates a database, so it runs as the PostgreSQL superuser
// (PG_SUPERUSER) on a machine where we have one (the owner's PC or the backup machine), never on the managed host.
// Never run against production from a laptop over the open internet without TLS (PGSSLMODE=require); copy the file
// off-site (docs/ops/backup-restore.md).
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { connectionConfig, optionalEnv, REPO_ROOT } from './env';

const run = promisify(execFile);

export interface Manifest {
  database: string;
  createdAt: string;
  serverVersion: string;
  lastMigration: string | null;
  tables: Record<string, number>;
  sha256: string;
}

const pgBin = (name: string) => {
  const dir = optionalEnv('PG_BIN', '');
  return dir ? join(dir, name) : name;
};

/** pg (Node) understands PGSSLMODE=no-verify (encrypted, certificate not checked); libpq (pg_dump, pg_restore) does
 *  not, and its `require` means exactly that. Exported for the unit test. */
export function libpqSslMode(mode: string | undefined): string | undefined {
  return mode === 'no-verify' ? 'require' : mode;
}

function roleEnv(role: 'superuser' | 'migrator', database: string) {
  const c = connectionConfig(role, database);
  const env: NodeJS.ProcessEnv = { ...process.env, PGHOST: c.host, PGPORT: String(c.port), PGUSER: c.user, PGPASSWORD: c.password };
  const ssl = libpqSslMode(process.env.PGSSLMODE);
  if (ssl === undefined) delete env.PGSSLMODE;
  else env.PGSSLMODE = ssl;
  return { conn: c, env };
}
const superEnv = (database: string) => roleEnv('superuser', database);

async function withClient<T>(c: pg.ClientConfig, fn: (cl: pg.Client) => Promise<T>): Promise<T> {
  const cl = new pg.Client(c);
  await cl.connect();
  try {
    return await fn(cl);
  } finally {
    await cl.end();
  }
}

/** Exact row count of every table in public, plus the last applied migration. */
async function snapshot(cl: pg.Client): Promise<{ tables: Record<string, number>; lastMigration: string | null }> {
  const { rows } = await cl.query<{ t: string }>(
    `SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const tables: Record<string, number> = {};
  for (const { t } of rows) {
    const r = await cl.query<{ n: string }>(`SELECT count(*)::text AS n FROM public.${pg.escapeIdentifier(t)}`);
    tables[t] = Number(r.rows[0]!.n);
  }
  const m = await cl.query<{ v: string | null }>(
    `SELECT max(filename) AS v FROM ezitrd_meta.schema_migrations`,
  );
  return { tables, lastMigration: m.rows[0]?.v ?? null };
}

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

export const backupDir = () => resolve(REPO_ROOT, optionalEnv('BACKUP_DIR', './backups'));

export async function backup(database: string, log: (m: string) => void): Promise<string> {
  const dir = backupDir();
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z');
  const file = join(dir, `${database}_${stamp}.dump`);
  const { conn, env } = roleEnv('migrator', database);

  // Counts first, then the dump. pg_dump takes one consistent snapshot; rows written between the two steps make
  // the drill report a difference, so run backups when nobody is posting (night) or read the report with that in
  // mind.
  const snap = await withClient(conn, snapshot);
  const serverVersion = await withClient(conn, async (cl) => (await cl.query('SHOW server_version')).rows[0].server_version as string);
  await run(pgBin('pg_dump'), ['--format=custom', '--compress=6', '--enable-row-security', '--file', file, '--dbname', database], { env });
  const manifest: Manifest = {
    database,
    createdAt: new Date().toISOString(),
    serverVersion,
    lastMigration: snap.lastMigration,
    tables: snap.tables,
    sha256: await sha256File(file),
  };
  await writeFile(`${file}.json`, JSON.stringify(manifest, null, 2));
  log(`backup written: ${file}`);
  log(`tables: ${Object.keys(snap.tables).length}, rows: ${Object.values(snap.tables).reduce((a, b) => a + b, 0)}`);

  // Retention: keep the newest BACKUP_KEEP dumps of this database.
  const keep = Number(optionalEnv('BACKUP_KEEP', '14'));
  const mine = (await readdir(dir)).filter((f) => f.startsWith(`${database}_`) && f.endsWith('.dump')).sort();
  for (const old of mine.slice(0, Math.max(0, mine.length - keep))) {
    await rm(join(dir, old), { force: true });
    await rm(join(dir, `${old}.json`), { force: true });
    log(`removed old backup: ${old}`);
  }
  return file;
}

export interface DrillResult {
  ok: boolean;
  lines: string[];
}

export async function restoreDrill(file: string, opts: { keep: boolean }): Promise<DrillResult> {
  const lines: string[] = [];
  let ok = true;
  const check = (pass: boolean, text: string) => {
    lines.push(`${pass ? 'ok  ' : 'FAIL'}  ${text}`);
    if (!pass) ok = false;
  };
  // pnpm runs the script inside packages/db; a relative path means relative to where the command was typed.
  const path = resolve(process.env.INIT_CWD ?? process.cwd(), file);
  const manifest = JSON.parse(await readFile(`${path}.json`, 'utf8')) as Manifest;
  check((await sha256File(path)) === manifest.sha256, `checksum of ${basename(path)}`);

  const target = `ezitrd_restore_${Date.now()}`;
  const { conn: adminConn, env } = superEnv('postgres');
  await withClient(adminConn, (cl) => cl.query(`CREATE DATABASE ${pg.escapeIdentifier(target)}`));
  const started = Date.now();
  try {
    await run(pgBin('pg_restore'), ['--exit-on-error', '--dbname', target, path], { env });
    check(true, `pg_restore into ${target} (${((Date.now() - started) / 1000).toFixed(1)} s)`);

    await withClient(superEnv(target).conn, async (cl) => {
      const snap = await snapshot(cl);
      const diffs = Object.keys({ ...manifest.tables, ...snap.tables }).filter(
        (t) => manifest.tables[t] !== snap.tables[t],
      );
      const total = Object.values(snap.tables).reduce((a, b) => a + b, 0);
      check(
        diffs.length === 0,
        diffs.length === 0
          ? `row counts match the manifest (${Object.keys(snap.tables).length} tables, ${total} rows)`
          : `row counts differ: ${diffs.map((t) => `${t} ${manifest.tables[t] ?? '-'} -> ${snap.tables[t] ?? '-'}`).join(', ')}`,
      );
      check(snap.lastMigration === manifest.lastMigration, `last migration ${snap.lastMigration ?? 'none'}`);
      await cl.query('SELECT assert_rls_coverage()');
      check(true, 'assert_rls_coverage() passes');
      const mism = await cl.query<{ n: string }>('SELECT count(*)::text AS n FROM v_stock_balance_mismatch');
      check(mism.rows[0]!.n === '0', `stock balances match their movements (${mism.rows[0]!.n} mismatches)`);
    });

    // Fail-closed after restore: the app role, with no tenant set, sees no tenant rows.
    await withClient(connectionConfig('app', target), async (cl) => {
      const r = await cl.query<{ n: string }>('SELECT count(*)::text AS n FROM app_user');
      check(r.rows[0]!.n === '0', 'app role without a tenant sees 0 users (RLS still on)');
    });
  } catch (e) {
    check(false, `drill stopped: ${(e as Error).message.split('\n')[0]}`);
  } finally {
    if (!opts.keep) {
      await withClient(adminConn, (cl) => cl.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(target)} WITH (FORCE)`));
      lines.push(`      throwaway database ${target} dropped`);
    } else lines.push(`      throwaway database ${target} kept (--keep)`);
  }
  lines.unshift(
    `Restore drill ${new Date().toISOString()}: ${basename(path)} (made ${manifest.createdAt} on PostgreSQL ${manifest.serverVersion})`,
  );
  return { ok, lines };
}
