// Audit log: every create/update/delete/post/cancel (and security events) with actor, before/after and ip.
// Written in the SAME transaction as the change, so a rolled-back change leaves no audit row and vice versa.
import type { TenantTx } from '@ezitrd/db';

export interface AuditEntry {
  action: string; // 'user.create', 'auth.login_fail', 'settings.branding_update', ...
  entityType?: string;
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

export interface AuditActor {
  tenantId: string;
  actorUserId: string | null;
  ip: string | null;
}

// Never store secrets in the audit log, even hashed.
const SECRET_KEYS = new Set([
  'password',
  'password_hash',
  'passwordHash',
  'totp_secret',
  'token',
  'token_hash',
  'refresh_hash',
]);

export function scrub(data: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!data) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (SECRET_KEYS.has(k)) continue;
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  return out;
}

export async function writeAudit(trx: TenantTx, actor: AuditActor, e: AuditEntry): Promise<void> {
  await trx
    .insertInto('audit_log')
    .values({
      tenant_id: actor.tenantId,
      actor_user_id: actor.actorUserId,
      action: e.action,
      entity_type: e.entityType ?? null,
      entity_id: e.entityId ?? null,
      before_data: e.before ? JSON.stringify(scrub(e.before)) : null,
      after_data: e.after ? JSON.stringify(scrub(e.after)) : null,
      ip: actor.ip,
    })
    .execute();
}
