// Database connections. Two kinds are used at runtime:
//   AppDb       ezitrd_app (NOBYPASSRLS). The API request path. Use ONLY through withTenant().
//   PlatformDb  ezitrd_platform (all tenants via the platform_access policy, D-150). Tenant creation, platform jobs. ONLY code under
//               packages/api/src/platform may use it (enforced by `pnpm lint:tenancy`).
// The migrator connection is used only by the migration runner (migrate.ts), never at runtime.
//
// The two types are "branded" so TypeScript refuses to pass a PlatformDb where an AppDb is expected.
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { connectionConfig } from './env';
import type { DB } from './schema';

// DATE columns come back as 'YYYY-MM-DD' strings, never JS Date (which would shift with the server timezone).
// NUMERIC and BIGINT already come back as strings (pg default); keep it that way: no floats for money/qty.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

export type AppDb = Kysely<DB> & { readonly __role: 'app' };
export type PlatformDb = Kysely<DB> & { readonly __role: 'platform' };

export interface PoolOptions {
  database: string;
  max?: number;
  /** Server-side statement timeout in ms. 15 s default is ESTIMATED; tune after measuring. */
  statementTimeoutMs?: number;
}

function makePool(role: 'app' | 'platform', o: PoolOptions): pg.Pool {
  return new pg.Pool({
    ...connectionConfig(role, o.database),
    max: o.max ?? (role === 'app' ? 10 : 2),
    application_name: `ezitrd_${role}`,
    statement_timeout: o.statementTimeoutMs ?? 15_000,
  });
}

export function createAppDb(o: PoolOptions): AppDb {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool: makePool('app', o) }) }) as AppDb;
}

export function createPlatformDb(o: PoolOptions): PlatformDb {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool: makePool('platform', o) }) }) as PlatformDb;
}
