// Tenant resolution from the Host header (docs/05 §2). Never from body, query, path or custom headers.
//
// The host comes from requestHost() in client.ts: the Host header only, unless TRUST_FORWARDED_HOST is on (D-129).
import { sql, type AppDb } from '@ezitrd/db';
import { SUBDOMAIN_RE } from '@ezitrd/shared';

export interface ResolvedTenant {
  id: string;
  subdomain: string;
  companyName: string;
  logoPath: string | null;
  brandColor: string;
  status: 'trial' | 'active' | 'grace' | 'read_only' | 'closed';
}

/** 'abc.ezitrd.com' -> 'abc' when baseDomain is 'ezitrd.com'. Anything else (apex, nested, bad chars) -> null. */
export function subdomainFromHost(hostname: string, baseDomain: string): string | null {
  const host = hostname.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  const suffix = `.${baseDomain}`;
  if (!host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  return SUBDOMAIN_RE.test(label) ? label : null;
}

/** The host is the landing site (D-147): exactly the base domain or www.<base domain>. */
export function isApexHost(hostname: string, baseDomain: string): boolean {
  const h = hostname.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  return h === baseDomain || h === `www.${baseDomain}`;
}

export async function resolveTenant(db: AppDb, subdomain: string): Promise<ResolvedTenant | null> {
  // resolve_tenant() is SECURITY DEFINER: works with no tenant context, returns branding + status only,
  // and never returns closed tenants.
  const { rows } = await sql<{
    id: string;
    company_name: string;
    logo_path: string | null;
    brand_color: string;
    status: ResolvedTenant['status'];
  }>`SELECT * FROM resolve_tenant(${subdomain})`.execute(db);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    subdomain,
    companyName: r.company_name,
    logoPath: r.logo_path,
    brandColor: r.brand_color,
    status: r.status,
  };
}
