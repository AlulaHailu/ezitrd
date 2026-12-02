// Direct database access for browser tests: make "time pass" on the server the same way the API idle tests do
// (move user_session.last_activity_at back), and look at stored files. Platform role, test database only.
import { createPlatformDb, sql, type PlatformDb } from '../../packages/db/src/index';
import { state } from './helpers';

let db: PlatformDb | null = null;
const conn = () => (db ??= createPlatformDb({ database: state().database, max: 1 }));

/** Pretend `minutes` passed since every live session of this user last did something. */
export async function ageSessions(subdomain: string, email: string, minutes: number): Promise<void> {
  await sql`UPDATE user_session s SET last_activity_at = last_activity_at - make_interval(secs => ${minutes * 60})
            FROM app_user u JOIN tenant t ON t.id = u.tenant_id
            WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id AND t.subdomain = ${subdomain}
              AND u.email = ${email} AND s.revoked_at IS NULL`.execute(conn());
}

/** D-135: how many uploaded files each tenant has in the database (subdomain -> count, tenants with files only). */
export async function filesPerTenant(): Promise<Record<string, number>> {
  const { rows } = await sql<{ subdomain: string; n: number }>`
    SELECT t.subdomain, count(*)::int AS n FROM tenant_file f JOIN tenant t ON t.id = f.tenant_id
    GROUP BY t.subdomain`.execute(conn());
  return Object.fromEntries(rows.map((r) => [r.subdomain, r.n]));
}

/** D-153: pretend `minutes` passed since this staff member's console sessions last did something. */
export async function ageAdminSessions(email: string, minutes: number): Promise<void> {
  await sql`UPDATE platform_session s SET last_activity_at = last_activity_at - make_interval(secs => ${minutes * 60})
            FROM platform_admin a WHERE a.id = s.admin_id AND a.email = ${email} AND s.revoked_at IS NULL`.execute(conn());
}

export async function closeSql(): Promise<void> {
  await db?.destroy();
  db = null;
}

/** D-152: the internal workspace codes of the businesses with this exact name (signup creates them). */
export async function tenantsNamed(companyName: string): Promise<string[]> {
  const { rows } = await sql<{ subdomain: string }>`
    SELECT subdomain FROM tenant WHERE company_name = ${companyName} ORDER BY subdomain`.execute(conn());
  return rows.map((r) => r.subdomain);
}
