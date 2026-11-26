// Tenant uploads (today: logos only), stored in the database table tenant_file (D-135), inside the request's
// tenant transaction: RLS keeps each tenant's files apart, backups cover them, and a deploy cannot lose them.
// Keys are ALWAYS built by the server from the verified tenant id; a client never supplies a path.
// Layout: tenants/<tenant_id>/logo-<hash>.png
import type { TenantTx } from '@ezitrd/db';

const LOGO_KEY =
  /^tenants\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/logo-[0-9a-f]{16}\.png$/;

export function logoKey(tenantId: string, contentHash: string): string {
  const key = `tenants/${tenantId}/logo-${contentHash.slice(0, 16)}.png`;
  if (!LOGO_KEY.test(key)) throw new Error('invalid logo key');
  return key;
}

/** True only if `key` is a logo key that belongs to `tenantId`. */
export function isTenantLogoKey(key: string | null | undefined, tenantId: string): key is string {
  return !!key && LOGO_KEY.test(key) && key.startsWith(`tenants/${tenantId}/`);
}

/** Stores a PNG under `key`. The same bytes uploaded again give the same key: nothing new is written. */
export async function putTenantFile(
  trx: TenantTx,
  tenantId: string,
  key: string,
  data: Buffer,
): Promise<void> {
  if (!isTenantLogoKey(key, tenantId)) throw new Error('invalid storage key');
  await trx
    .insertInto('tenant_file')
    .values({ tenant_id: tenantId, key, content_type: 'image/png', data })
    .onConflict((oc) => oc.columns(['tenant_id', 'key']).doNothing())
    .execute();
}

/** The file's bytes, or null. RLS already limits the read to the current tenant; the filter repeats it. */
export async function getTenantFile(trx: TenantTx, tenantId: string, key: string): Promise<Buffer | null> {
  const row = await trx
    .selectFrom('tenant_file')
    .select('data')
    .where('tenant_id', '=', tenantId)
    .where('key', '=', key)
    .executeTakeFirst();
  return row ? Buffer.from(row.data) : null;
}

/** Deletes the tenant's files except `keep` (the current logo), so replaced or removed logos do not pile up. */
export async function deleteOtherTenantFiles(
  trx: TenantTx,
  tenantId: string,
  keep: string | null,
): Promise<void> {
  let q = trx.deleteFrom('tenant_file').where('tenant_id', '=', tenantId);
  if (keep) q = q.where('key', '<>', keep);
  await q.execute();
}
