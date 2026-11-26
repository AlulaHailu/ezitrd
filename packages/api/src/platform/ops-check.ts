// B5: server health facts and the rules that turn them into warnings. Run by `pnpm ops:check` (a scheduled job on
// the server, as the platform role, outside the request path). The rules are pure so they can be unit-tested.
import { readdir, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type PlatformDb } from '@ezitrd/db';

export interface OpsFacts {
  dbSizeMb: number;
  dbLimitMb: number;
  connections: number;
  maxConnections: number;
  /** Rows in v_stock_balance_mismatch: stock_balance that no longer equals the sum of its movements. */
  stockMismatches: number;
  /** Free space on the disk the check runs on, null if it cannot be read. */
  diskFreeMb: number | null;
  diskTotalMb: number | null;
  /** Uploaded files (logos) in the database, all tenants (D-135). */
  filesMb: number;
  /** Age of the newest file in BACKUP_DIR in hours; null = BACKUP_DIR not set (backups made elsewhere). */
  newestBackupHours: number | null;
}

export interface Finding {
  level: 'ok' | 'warn';
  text: string;
}

// Thresholds. ESTIMATED: tune after the first weeks of the beta.
export const DB_WARN_SHARE = 0.8;
export const CONN_WARN_SHARE = 0.8;
export const DISK_WARN_FREE_SHARE = 0.15;
export const BACKUP_WARN_HOURS = 26; // nightly backup + 2 h slack

const mb = (n: number) => `${n.toFixed(0)} MB`;

export function evaluate(f: OpsFacts): Finding[] {
  const out: Finding[] = [];
  const dbShare = f.dbSizeMb / f.dbLimitMb;
  out.push({
    level: dbShare >= DB_WARN_SHARE ? 'warn' : 'ok',
    text: `Database size ${mb(f.dbSizeMb)} of ${mb(f.dbLimitMb)} (${(dbShare * 100).toFixed(0)} %)`,
  });
  out.push({
    level: f.connections >= f.maxConnections * CONN_WARN_SHARE ? 'warn' : 'ok',
    text: `Database connections ${f.connections} of ${f.maxConnections}`,
  });
  out.push({ level: 'ok', text: `Uploaded files in the database ${f.filesMb.toFixed(1)} MB` });
  out.push({
    level: f.stockMismatches > 0 ? 'warn' : 'ok',
    text:
      f.stockMismatches > 0
        ? `Stock balances that do not match their movements: ${f.stockMismatches} (investigate before more posting)`
        : 'Stock balances match their movements',
  });
  if (f.diskFreeMb === null || f.diskTotalMb === null) {
    out.push({ level: 'warn', text: 'Free disk space could not be read' });
  } else {
    out.push({
      level: f.diskFreeMb / f.diskTotalMb < DISK_WARN_FREE_SHARE ? 'warn' : 'ok',
      text: `Disk free ${mb(f.diskFreeMb)} of ${mb(f.diskTotalMb)}`,
    });
  }
  if (f.newestBackupHours !== null) {
    out.push({
      level: f.newestBackupHours > BACKUP_WARN_HOURS ? 'warn' : 'ok',
      text: Number.isFinite(f.newestBackupHours)
        ? `Newest backup ${f.newestBackupHours.toFixed(1)} h old`
        : 'No backup file found',
    });
  }
  return out;
}

async function newestFileHours(dir: string): Promise<number> {
  let newest = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.isFile()) newest = Math.max(newest, (await stat(join(dir, e.name))).mtimeMs);
  }
  return newest === 0 ? Infinity : (Date.now() - newest) / 3_600_000;
}

export async function gatherFacts(
  db: PlatformDb,
  o: { dbLimitMb: number; backupDir: string | null },
): Promise<OpsFacts> {
  const { rows } = await sql<{ size: string; conns: string; maxc: string; mism: string; files: string }>`
    SELECT pg_database_size(current_database())::text AS size,
           (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::text AS conns,
           current_setting('max_connections') AS maxc,
           (SELECT count(*) FROM v_stock_balance_mismatch)::text AS mism,
           (SELECT coalesce(sum(octet_length(data)), 0) FROM tenant_file)::text AS files`.execute(db);
  const r = rows[0]!;
  let diskFreeMb: number | null = null;
  let diskTotalMb: number | null = null;
  try {
    const fs = await statfs('.');
    diskFreeMb = (fs.bavail * fs.bsize) / 1048576;
    diskTotalMb = (fs.blocks * fs.bsize) / 1048576;
  } catch {
    /* reported as a warning */
  }
  return {
    dbSizeMb: Number(r.size) / 1048576,
    dbLimitMb: o.dbLimitMb,
    connections: Number(r.conns),
    maxConnections: Number(r.maxc),
    stockMismatches: Number(r.mism),
    diskFreeMb,
    diskTotalMb,
    filesMb: Number(r.files) / 1048576,
    newestBackupHours: o.backupDir ? await newestFileHours(o.backupDir) : null,
  };
}
