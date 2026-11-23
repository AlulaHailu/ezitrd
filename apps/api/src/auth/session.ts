// D-83 idle timeout, enforced on the server.
// A session is one refresh family (user_session.family_id); the access token carries it as `sid`.
// Its live row (revoked_at IS NULL) holds last_activity_at. Activity = any signed-in request (written at most
// once per activityThrottleSec) or the heartbeat route (always written). /api/auth/refresh is not activity.
// All times come from the database clock (now()), never from the API server's clock.
import { sql, type TenantTx } from '@ezitrd/db';
import type { Config } from '../config';
import { writeAudit } from '../services/audit';

export type SessionCheck =
  { status: 'ok'; idleRemainingSec: number } | { status: 'idle' } | { status: 'gone' };

export const idleLimitSec = (config: Config) => config.idleTimeoutMin * 60;

/** SQL expression: seconds since the row's last activity (DB clock). */
export const idleSecondsSql = sql<number>`extract(epoch FROM now() - last_activity_at)::float8`;

/** Revoke every live row of a session. Returns how many rows were revoked (0 = it had already ended). */
export async function revokeFamily(trx: TenantTx, tenantId: string, familyId: string): Promise<number> {
  const r = await trx
    .updateTable('user_session')
    .set({ revoked_at: sql<Date>`now()` })
    .where('tenant_id', '=', tenantId)
    .where('family_id', '=', familyId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  return Number(r.numUpdatedRows);
}

/** Revoke an idle session and record it. The caller must let the transaction COMMIT (return, do not throw). */
export async function endIdleSession(
  trx: TenantTx,
  actor: { tenantId: string; userId: string; ip: string | null },
  familyId: string,
): Promise<void> {
  await revokeFamily(trx, actor.tenantId, familyId);
  await writeAudit(
    trx,
    { tenantId: actor.tenantId, actorUserId: actor.userId, ip: actor.ip },
    {
      action: 'auth.idle_timeout',
      entityType: 'app_user',
      entityId: actor.userId,
      after: { session: familyId },
    },
  );
}

/**
 * Called on every signed-in request. 'gone' = no live session (logged out, revoked, expired, or not this
 * tenant's: RLS hides other tenants' rows). 'idle' = over the limit; the session has been revoked.
 */
export async function checkAndTouchSession(
  trx: TenantTx,
  config: Config,
  s: { tenantId: string; userId: string; sid: string; ip: string | null },
  always: boolean,
): Promise<SessionCheck> {
  const row = await trx
    .selectFrom('user_session')
    .select(['id', idleSecondsSql.as('idle_sec')])
    .where('tenant_id', '=', s.tenantId) // defence in depth: RLS already limits to this tenant
    .where('family_id', '=', s.sid)
    .where('user_id', '=', s.userId)
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', sql<Date>`now()`)
    .executeTakeFirst();
  if (!row) return { status: 'gone' };

  const limit = idleLimitSec(config);
  if (row.idle_sec > limit) {
    await endIdleSession(trx, { tenantId: s.tenantId, userId: s.userId, ip: s.ip }, s.sid);
    return { status: 'idle' };
  }
  if (always || row.idle_sec >= config.activityThrottleSec) {
    await trx
      .updateTable('user_session')
      .set({ last_activity_at: sql<Date>`now()` })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', row.id)
      .where('revoked_at', 'is', null)
      .execute();
    return { status: 'ok', idleRemainingSec: limit };
  }
  return { status: 'ok', idleRemainingSec: Math.floor(limit - row.idle_sec) };
}
