// Loads the repo-root .env (if present) and exposes the database settings.
// Values already set in the real environment (e.g. in CI) always win over .env.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

let loaded = false;
export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  const file = join(REPO_ROOT, '.env');
  // process.loadEnvFile never overrides variables that are already set.
  if (existsSync(file)) process.loadEnvFile(file);
}

export function requireEnv(name: string): string {
  loadEnv();
  const v = process.env[name];
  if (v === undefined || v === '') {
    throw new Error(`Missing environment variable ${name}. Copy .env.example to .env and fill it in.`);
  }
  return v;
}

export function optionalEnv(name: string, fallback: string): string {
  loadEnv();
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

export type DbRole = 'superuser' | 'migrator' | 'app' | 'platform';

/** Connection settings for one role on one database. Built from parts so passwords never need URL-escaping. */
export function connectionConfig(role: DbRole, database: string) {
  const host = optionalEnv('PGHOST', 'localhost');
  const port = Number(optionalEnv('PGPORT', '5432'));
  switch (role) {
    case 'superuser':
      return { host, port, database, user: requireEnv('PG_SUPERUSER'), password: requireEnv('PG_SUPERUSER_PASSWORD') };
    case 'migrator':
      return { host, port, database, user: 'ezitrd_migrator', password: requireEnv('EZITRD_MIGRATOR_PASSWORD') };
    case 'app':
      return { host, port, database, user: 'ezitrd_app', password: requireEnv('EZITRD_APP_PASSWORD') };
    case 'platform':
      return { host, port, database, user: 'ezitrd_platform', password: requireEnv('EZITRD_PLATFORM_PASSWORD') };
  }
}

export function devDatabaseName(): string {
  return optionalEnv('PG_DATABASE', 'ezitrd_dev');
}
