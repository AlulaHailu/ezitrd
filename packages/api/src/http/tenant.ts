// Finding the tenant without a host (D-152: one address for every business). The tenant comes ONLY from a secret
// the server can check: the signed access token (tid), the refresh cookie's row, a one-time token's row, or the
// email being signed in (the password then decides). Never from the host, body, query, path or custom headers.
//
// All four lookups are SECURITY DEFINER functions (migration 0023) that return tenant ids only (plus branding for
// one id). They run on the app pool with no tenant context; everything after them runs inside withTenant.
import { sql, type AppDb } from '@ezitrd/db';

export interface ResolvedTenant {
  id: string;
  /** Internal workspace code (unique; CLI commands, export file name). Not part of any address any more. */
  subdomain: string;
  companyName: string;
  logoPath: string | null;
  brandColor: string;
  status: 'trial' | 'active' | 'grace' | 'read_only' | 'closed';
}

/** The tenant with this id, unless closed (or unknown). */
export async function resolveTenantById(db: AppDb, id: string): Promise<ResolvedTenant | null> {
  const { rows } = await sql<{
    id: string;
    subdomain: string;
    company_name: string;
    logo_path: string | null;
    brand_color: string;
    status: ResolvedTenant['status'];
  }>`SELECT * FROM resolve_tenant_by_id(${id}::uuid)`.execute(db);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    subdomain: r.subdomain,
    companyName: r.company_name,
    logoPath: r.logo_path,
    brandColor: r.brand_color,
    status: r.status,
  };
}

/** Sign-in / forgot password: tenants (not closed) with an active user of this email; with `only`, just that one
 *  (the business the person chose). Candidates only: the password or the emailed link decides. */
export async function loginTenants(db: AppDb, email: string, only?: string): Promise<string[]> {
  const { rows } = await sql<{ tenant_id: string }>`
    SELECT tenant_id FROM login_tenants(${email}, ${only ?? null}::uuid)`.execute(db);
  return rows.map((r) => r.tenant_id);
}

/** Refresh / sign-out: the tenant of the refresh token with this hash (not closed), or null. */
export async function sessionTenant(db: AppDb, refreshHash: string): Promise<string | null> {
  const { rows } = await sql<{ t: string | null }>`SELECT session_tenant(${refreshHash}) AS t`.execute(db);
  return rows[0]?.t ?? null;
}

/** Reset password / accept invite: the tenant of the one-time token with this hash and purpose, or null. */
export async function authTokenTenant(
  db: AppDb,
  tokenHash: string,
  purpose: 'reset' | 'invite',
): Promise<string | null> {
  const { rows } = await sql<{ t: string | null }>`SELECT auth_token_tenant(${tokenHash}, ${purpose}) AS t`.execute(
    db,
  );
  return rows[0]?.t ?? null;
}
