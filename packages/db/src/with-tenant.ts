// The single entry point for tenant data (docs/05-security-multitenancy.md §1).
//
// Same semantics as the reference implementation in docs/05:
//   BEGIN -> set_config('app.tenant_id', <id>, true) -> your code -> COMMIT (or ROLLBACK on error)
// The third argument `true` makes the setting transaction-local: it vanishes at COMMIT/ROLLBACK, so a pooled
// connection can never carry one tenant's context into the next request. Works behind PgBouncer in
// transaction mode; session-level SET would not.
//
// Difference from docs/05 (approved 2026-11-23): implemented with a Kysely transaction, so `fn` receives a
// typed `trx` instead of a raw pg PoolClient. Raw SQL is still available inside: sql`...`.execute(trx).
import { sql, type Transaction } from 'kysely';
import type { AppDb, PlatformDb } from './pools';
import type { DB } from './schema';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TenantTx = Transaction<DB> & { readonly __tenantId: string };
export type PlatformTx = Transaction<DB> & { readonly __platform: true };

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

export async function withTenant<T>(db: AppDb, tenantId: string, fn: (trx: TenantTx) => Promise<T>): Promise<T> {
  if (!isUuid(tenantId)) throw new Error('invalid tenant id');
  return db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(trx);
    return fn(trx as TenantTx);
  });
}

/**
 * A transaction on the platform (all-tenant, D-150) connection. Only for packages/api/src/platform code:
 * tenant creation, cross-tenant jobs that list tenant ids. Never for reading one tenant's business data;
 * use withTenant on the app connection for that, even inside a job.
 */
export async function withPlatform<T>(db: PlatformDb, fn: (trx: PlatformTx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => fn(trx as PlatformTx));
}
