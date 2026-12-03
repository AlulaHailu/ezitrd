// Support access, console side (D-153 step 7, plan §3.9). Staff (owner or support role) open a business READ-ONLY,
// only while its Admin has an open grant (Settings -> Support access, routes/support.ts). Platform pool only.
//   openSupportView  checks the business (not closed) and the grant, writes both audit logs, returns a support token
//   renewSupportView a fresh token while the grant is open and the staff member is still active (the tab calls it)
//   supportViewAuditor  the console-log half of "every page support opens is logged in both logs" (route.ts calls it)
import { sql, withPlatform, type PlatformDb, type PlatformTx } from '@ezitrd/db';
import { signSupportToken, SUPPORT_TTL_SEC, verifySupportToken } from '../../auth/support-token';
import type { Config } from '../../config';
import { HttpError } from '../../http/errors';
import type { SupportViewEvent } from '../../http/route';
import { writePlatformAudit } from './accounts';

const NOT_FOUND = () => new HttpError(404, 'NOT_FOUND', 'Not found');
const UNAUTH = () => new HttpError(401, 'UNAUTHORIZED', 'Please sign in');

export interface SupportView {
  token: string;
  /** When this token stops working (renew before). */
  expiresAt: string;
  /** When the business's grant ends. */
  until: string;
  tenantId: string;
  companyName: string;
}

async function openGrant(trx: PlatformTx, tenantId: string) {
  return trx
    .selectFrom('support_grant as g')
    .innerJoin('tenant as t', 't.id', 'g.tenant_id')
    .select(['g.id', 'g.until', 't.company_name', 't.status'])
    .where('g.tenant_id', '=', tenantId)
    .where('g.ended_at', 'is', null)
    .where('g.until', '>', sql<Date>`now()`)
    .where('t.status', '<>', 'closed')
    .executeTakeFirst();
}

async function issue(
  config: Config,
  staff: { id: string; name: string },
  tenantId: string,
  grant: { id: string; until: Date; company_name: string },
): Promise<SupportView> {
  const ttl = Math.min(SUPPORT_TTL_SEC, Math.floor((grant.until.getTime() - Date.now()) / 1000));
  if (ttl < 1) throw NOT_FOUND();
  const token = await signSupportToken(
    config.platformAdmin!.jwtSecret,
    { staffId: staff.id, staffName: staff.name, tenantId, grantId: grant.id },
    ttl,
  );
  return {
    token,
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    until: grant.until.toISOString(),
    tenantId,
    companyName: grant.company_name,
  };
}

/** The open grant of a business for the console's business page, or null. */
export async function supportGrantOf(
  db: PlatformDb,
  tenantId: string,
): Promise<{ until: Date; reason: string | null } | null> {
  const g = await db
    .selectFrom('support_grant')
    .select(['until', 'reason'])
    .where('tenant_id', '=', tenantId)
    .where('ended_at', 'is', null)
    .where('until', '>', sql<Date>`now()`)
    .executeTakeFirst();
  return g ?? null;
}

export async function openSupportView(
  db: PlatformDb,
  config: Config,
  staff: { id: string; name: string; email: string },
  tenantId: string,
  ip: string | null,
): Promise<SupportView> {
  return withPlatform(db, async (trx) => {
    const grant = await openGrant(trx, tenantId);
    if (!grant) throw NOT_FOUND();
    // Both logs, same transaction: the business sees who opened it, the console log has it too.
    await trx
      .insertInto('audit_log')
      .values({
        tenant_id: tenantId,
        actor_user_id: null,
        action: 'support_access.open',
        entity_type: 'support_grant',
        entity_id: grant.id,
        after_data: JSON.stringify({ staff: staff.name, via: 'console' }),
        ip,
      })
      .execute();
    await writePlatformAudit(trx, {
      adminId: staff.id,
      email: staff.email,
      action: 'support.open_view',
      tenantId,
      entityType: 'support_grant',
      entityId: grant.id,
      after: { until: grant.until.toISOString() },
      ip,
    });
    return issue(config, staff, tenantId, grant);
  });
}

/** A fresh token for the same staff member, business and grant. The old token must still be valid (not expired). */
export async function renewSupportView(
  db: PlatformDb,
  config: Config,
  token: string,
  ip: string | null,
): Promise<SupportView> {
  const claims = await verifySupportToken(config.platformAdmin!.jwtSecret, token);
  if (!claims) throw UNAUTH();
  return withPlatform(db, async (trx) => {
    const staff = await trx
      .selectFrom('platform_admin')
      .select(['id', 'email', 'full_name', 'role'])
      .where('id', '=', claims.staffId)
      .where('is_active', '=', true)
      .where('totp_enabled_at', 'is not', null)
      .executeTakeFirst();
    if (!staff || !['owner', 'support'].includes(staff.role)) throw UNAUTH();
    const grant = await openGrant(trx, claims.tenantId);
    if (!grant || grant.id !== claims.grantId) throw NOT_FOUND();
    await writePlatformAudit(trx, {
      adminId: staff.id,
      email: staff.email,
      action: 'support.renew_view',
      tenantId: claims.tenantId,
      entityType: 'support_grant',
      entityId: grant.id,
      ip,
    });
    return issue(config, { id: staff.id, name: staff.full_name }, claims.tenantId, grant);
  });
}

/** Writes one console audit row per page a support token opens (Deps.onSupportView). */
export function supportViewAuditor(db: PlatformDb): (e: SupportViewEvent) => Promise<void> {
  return (e) =>
    withPlatform(db, (trx) =>
      writePlatformAudit(trx, {
        adminId: e.staffId,
        action: 'support.view',
        tenantId: e.tenantId,
        entityType: 'support_grant',
        entityId: e.grantId,
        after: { path: e.path },
        ip: e.ip,
      }),
    );
}
