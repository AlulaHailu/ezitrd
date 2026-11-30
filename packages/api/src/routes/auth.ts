// Authentication (docs/05 §2). All lookups happen INSIDE withTenant for the Host's tenant, so the same email
// can exist in different tenants and a user of tenant A can never sign in on tenant B's host.
import { randomUUID } from 'node:crypto';
import { sql, type TenantTx } from '@ezitrd/db';
import { changePasswordBody, forgotPasswordBody, loginBody, setPasswordBody } from '@ezitrd/shared';
import { webUrl, type Config } from '../config';
import { newOneTimeToken, sha256, signAccessToken } from '../auth/crypto';
import { endIdleSession, idleLimitSec, idleSecondsSql, revokeFamily } from '../auth/session';
import { badRequest, sessionIdle, unauthorized } from '../http/errors';
import { route, type Ctx, type RouteDef } from '../http/route';
import { offeredLanguages, screenLanguage } from '../services/language';
import { calendarPref } from './settings';

export const REFRESH_COOKIE = 'ezitrd_rt';
const COOKIE_PATH = '/api/auth';
// D-131: a refresh token rotated less than this many seconds ago is a second tab racing, not theft (if the session
// is still alive). Long enough for a slow mobile connection, short enough to keep the theft window small.
export const REFRESH_GRACE_SEC = 30;
const LOCK_AFTER = 5; // failed attempts before lockout starts. PROPOSED.
const GENERIC_LOGIN_ERROR = {
  error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' },
};

/** Lockout: after LOCK_AFTER failures, lock for 1, 2, 4, 8 … minutes, capped at 60. PROPOSED (docs: "exponential"). */
export function lockMinutes(failedAttempts: number): number {
  if (failedAttempts < LOCK_AFTER) return 0;
  return Math.min(60, 2 ** (failedAttempts - LOCK_AFTER));
}

// Host-only cookie (no Domain attribute): never shared across tenant subdomains (docs/05 §2.6).
// No Max-Age/Expires: a browser-session cookie, so closing the browser ends the session (D-83).
const refreshCookieOptions = (config: Config) =>
  ({ httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', path: COOKIE_PATH }) as const;

function setRefreshCookie(ctx: Ctx, token: string): void {
  ctx.setCookie(REFRESH_COOKIE, token, refreshCookieOptions(ctx.deps.config));
}

function clearRefreshCookie(ctx: Ctx): void {
  ctx.clearCookie(REFRESH_COOKIE, refreshCookieOptions(ctx.deps.config));
}

/** New refresh row. On rotation pass the old row's last activity: a refresh is not user activity (D-83). */
async function startSession(
  ctx: Ctx,
  familyId: string,
  userId: string,
  lastActivityAt?: Date,
): Promise<string> {
  const { token, hash } = newOneTimeToken();
  await ctx.trx
    .insertInto('user_session')
    .values({
      tenant_id: ctx.tenant.id,
      user_id: userId,
      refresh_hash: hash,
      family_id: familyId,
      ip: ctx.ip,
      user_agent: (ctx.headers.get('user-agent') ?? '').slice(0, 300),
      expires_at: sql<Date>`now() + make_interval(hours => ${ctx.deps.config.refreshBackstopHours})`,
      ...(lastActivityAt ? { last_activity_at: lastActivityAt } : {}),
    })
    .execute();
  return token;
}

export async function revokeAllSessions(trx: TenantTx, tenantId: string, userId: string): Promise<void> {
  await trx
    .updateTable('user_session')
    .set({ revoked_at: sql<Date>`now()` })
    .where('tenant_id', '=', tenantId)
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .execute();
}

async function sessionPayload(ctx: Ctx, userId: string, sid: string, idleRemainingSec: number) {
  const u = await ctx.trx
    .selectFrom('app_user as u')
    .innerJoin('role as r', (j) => j.onRef('r.id', '=', 'u.role_id').onRef('r.tenant_id', '=', 'u.tenant_id'))
    .select(['u.id', 'u.email', 'u.full_name', 'u.token_version', 'u.language', 'r.id as role_id', 'r.code', 'r.name'])
    .where('u.tenant_id', '=', ctx.tenant.id)
    .where('u.id', '=', userId)
    .executeTakeFirstOrThrow();
  const perms = await ctx.trx
    .selectFrom('role_permission')
    .select('permission_key')
    .where('tenant_id', '=', ctx.tenant.id)
    .where('role_id', '=', u.role_id)
    .orderBy('permission_key')
    .execute();
  const accessToken = await signAccessToken(ctx.deps.config, {
    sub: u.id,
    tid: ctx.tenant.id,
    rid: u.role_id,
    ver: u.token_version,
    sid,
  });
  return {
    accessToken,
    expiresIn: ctx.deps.config.accessTokenTtlSec,
    /** Seconds until idle sign-out unless the user does something (the browser times its warning from it). */
    idleRemainingSec,
    user: {
      id: u.id,
      email: u.email,
      fullName: u.full_name,
      role: { id: u.role_id, code: u.code, name: u.name },
    },
    permissions: perms.map((p) => p.permission_key),
    /** D-110: the web app formats and takes every date in this calendar from the first screen on. */
    calendar: await calendarPref(ctx.trx, ctx.tenant.id),
    /** D-149: the first screen is already in the user's language. */
    language: screenLanguage(u.language, ctx.deps.config),
    languages: offeredLanguages(ctx.deps.config),
  };
}

/** Shared by password reset and invite acceptance: consume a one-time token and set the password. */
async function consumeTokenAndSetPassword(
  ctx: Ctx<unknown, unknown, { token: string; password: string }>,
  purpose: 'reset' | 'invite',
) {
  const row = await ctx.trx
    .selectFrom('auth_token')
    .select(['id', 'user_id'])
    .where('tenant_id', '=', ctx.tenant.id)
    .where('token_hash', '=', sha256(ctx.body.token))
    .where('purpose', '=', purpose)
    .where('used_at', 'is', null)
    .where('expires_at', '>', sql<Date>`now()`)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw badRequest('This link is invalid or has expired. Ask for a new one.');

  const user = await ctx.trx
    .selectFrom('app_user')
    .select(['id', 'is_active'])
    .where('tenant_id', '=', ctx.tenant.id)
    .where('id', '=', row.user_id)
    .executeTakeFirstOrThrow();
  if (!user.is_active) throw badRequest('This link is invalid or has expired. Ask for a new one.');

  await ctx.trx
    .updateTable('auth_token')
    .set({ used_at: sql<Date>`now()` })
    .where('tenant_id', '=', ctx.tenant.id)
    .where('id', '=', row.id)
    .execute();
  await ctx.trx
    .updateTable('app_user')
    .set({
      password_hash: await ctx.deps.passwords.hash(ctx.body.password),
      token_version: sql<number>`token_version + 1`,
      failed_attempts: 0,
      locked_until: null,
      must_change_password: false,
      ...(purpose === 'invite' ? { email_verified_at: sql<Date>`coalesce(email_verified_at, now())` } : {}),
    })
    .where('tenant_id', '=', ctx.tenant.id)
    .where('id', '=', row.user_id)
    .execute();
  await revokeAllSessions(ctx.trx, ctx.tenant.id, row.user_id);
  await writeAs(ctx, row.user_id, purpose === 'invite' ? 'auth.invite_accept' : 'auth.password_reset');
  return { ok: true };
}

/** Audit an event whose actor is the user being acted on (no signed-in user on these routes). */
async function writeAs(ctx: Ctx, userId: string, action: string, after?: Record<string, unknown>) {
  await ctx.trx
    .insertInto('audit_log')
    .values({
      tenant_id: ctx.tenant.id,
      actor_user_id: userId,
      action,
      entity_type: 'app_user',
      entity_id: userId,
      after_data: after ? JSON.stringify(after) : null,
      ip: ctx.ip,
    })
    .execute();
}

export const authRoutes: RouteDef[] = [
  route({
    method: 'POST',
    url: '/api/auth/login',
    auth: 'public',
    allowWhenReadOnly: true,
    body: loginBody,
    rateLimit: { max: 10, timeWindow: '1 minute' }, // per IP. PROPOSED.
    async handler(ctx) {
      const { trx, tenant, deps, body } = ctx;
      const user = await trx
        .selectFrom('app_user')
        .select(['id', 'password_hash', 'is_active', 'failed_attempts', 'locked_until'])
        .where('tenant_id', '=', tenant.id)
        .where('email', '=', body.email)
        .forUpdate()
        .executeTakeFirst();

      // Always one Argon2 verification, whether or not the user exists (no timing difference).
      const ok = await deps.passwords.verify(user?.password_hash ?? null, body.password);
      const locked = !!user?.locked_until && user.locked_until.getTime() > Date.now();

      if (!user || !user.is_active || locked || !ok) {
        if (user && user.is_active && !locked && !ok) {
          const attempts = user.failed_attempts + 1;
          const minutes = lockMinutes(attempts);
          await trx
            .updateTable('app_user')
            .set({
              failed_attempts: attempts,
              locked_until: minutes > 0 ? sql<Date>`now() + make_interval(mins => ${minutes})` : null,
            })
            .where('tenant_id', '=', tenant.id)
            .where('id', '=', user.id)
            .execute();
        }
        await ctx.audit({
          action: 'auth.login_fail',
          entityType: 'app_user',
          entityId: user?.id ?? null,
          after: {
            email: body.email,
            reason: !user
              ? 'unknown_email'
              : !user.is_active
                ? 'inactive'
                : locked
                  ? 'locked'
                  : 'bad_password',
          },
        });
        // Same response for every failure reason. Returned (not thrown) so the attempt counter is committed.
        ctx.status(401);
        return GENERIC_LOGIN_ERROR;
      }

      await trx
        .updateTable('app_user')
        .set({
          failed_attempts: 0,
          locked_until: null,
          last_login_at: sql<Date>`now()`,
          ...(deps.passwords.needsRehash(user.password_hash)
            ? { password_hash: await deps.passwords.hash(body.password) }
            : {}),
        })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', user.id)
        .execute();
      const family = randomUUID();
      const refresh = await startSession(ctx, family, user.id);
      await writeAs(ctx, user.id, 'auth.login');
      setRefreshCookie(ctx, refresh);
      return sessionPayload(ctx, user.id, family, idleLimitSec(deps.config));
    },
  }),

  route({
    method: 'POST',
    url: '/api/auth/refresh',
    auth: 'public',
    allowWhenReadOnly: true,
    // Per IP. Every full page load refreshes once, and an office of many users shares one IP, so this only stops
    // floods; guessing a 32-byte refresh token is not feasible anyway (D-122).
    rateLimit: { max: 300, timeWindow: '1 minute' },
    async handler(ctx) {
      const { trx, tenant, deps } = ctx;
      const presented = ctx.cookie(REFRESH_COOKIE);
      if (!presented) throw unauthorized();
      const session = await trx
        .selectFrom('user_session')
        .select([
          'id',
          'user_id',
          'family_id',
          'revoked_at',
          'expires_at',
          'last_activity_at',
          idleSecondsSql.as('idle_sec'),
          sql<number | null>`extract(epoch FROM now() - revoked_at)::float8`.as('revoked_sec'),
        ])
        .where('tenant_id', '=', tenant.id)
        .where('refresh_hash', '=', sha256(presented))
        .forUpdate()
        .executeTakeFirst();
      if (!session) {
        clearRefreshCookie(ctx);
        throw unauthorized();
      }
      if (session.revoked_at && session.revoked_sec !== null && session.revoked_sec <= REFRESH_GRACE_SEC) {
        // D-131: two tabs (or two page loads) sent the same cookie at once; the other request already rotated it.
        // If the session is still alive (a live row in the family), answer with an access token for it and leave the
        // cookie alone: the browser already holds the new one. After sign-out, idle or reuse the family has no live
        // row, so this falls through to the reuse check below.
        const live = await trx
          .selectFrom('user_session')
          .select([idleSecondsSql.as('idle_sec')])
          .where('tenant_id', '=', tenant.id)
          .where('family_id', '=', session.family_id)
          .where('revoked_at', 'is', null)
          .where('expires_at', '>', sql<Date>`now()`)
          .executeTakeFirst();
        const user = await trx
          .selectFrom('app_user')
          .select(['is_active'])
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', session.user_id)
          .executeTakeFirst();
        if (live && user?.is_active && live.idle_sec <= idleLimitSec(deps.config)) {
          return sessionPayload(
            ctx,
            session.user_id,
            session.family_id,
            Math.floor(idleLimitSec(deps.config) - live.idle_sec),
          );
        }
      }
      if (session.revoked_at) {
        // An already-rotated token was used again: it may have been stolen. Kill the whole family.
        await revokeFamily(trx, tenant.id, session.family_id);
        await writeAs(ctx, session.user_id, 'auth.refresh_reuse', { family_id: session.family_id });
        clearRefreshCookie(ctx);
        ctx.status(401);
        return { error: { code: 'UNAUTHORIZED', message: 'Please sign in' } };
      }
      const user = await trx
        .selectFrom('app_user')
        .select(['is_active'])
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', session.user_id)
        .executeTakeFirst();
      if (session.expires_at.getTime() <= Date.now() || !user?.is_active) {
        clearRefreshCookie(ctx);
        throw unauthorized();
      }
      if (session.idle_sec > idleLimitSec(deps.config)) {
        // D-83: refreshing does not revive an idle session. Returned (not thrown) so the revocation commits.
        await endIdleSession(
          trx,
          { tenantId: tenant.id, userId: session.user_id, ip: ctx.ip },
          session.family_id,
        );
        clearRefreshCookie(ctx);
        const e = sessionIdle(deps.config.idleTimeoutMin);
        ctx.status(401);
        return { error: { code: e.code, message: e.message } };
      }
      await trx
        .updateTable('user_session')
        .set({ revoked_at: sql<Date>`now()` })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', session.id)
        .execute();
      const next = await startSession(ctx, session.family_id, session.user_id, session.last_activity_at);
      setRefreshCookie(ctx, next);
      return sessionPayload(
        ctx,
        session.user_id,
        session.family_id,
        Math.floor(idleLimitSec(deps.config) - session.idle_sec),
      );
    },
  }),

  route({
    method: 'POST',
    url: '/api/auth/logout',
    auth: 'public',
    allowWhenReadOnly: true,
    async handler(ctx) {
      const presented = ctx.cookie(REFRESH_COOKIE);
      if (presented) {
        const s = await ctx.trx
          .selectFrom('user_session')
          .select(['family_id', 'user_id'])
          .where('tenant_id', '=', ctx.tenant.id)
          .where('refresh_hash', '=', sha256(presented))
          .executeTakeFirst();
        if (s) {
          // Audit only a real sign-out (not a session that already ended, e.g. by the idle timeout).
          if ((await revokeFamily(ctx.trx, ctx.tenant.id, s.family_id)) > 0) {
            await writeAs(ctx, s.user_id, 'auth.logout');
          }
        }
      }
      clearRefreshCookie(ctx);
      return { ok: true };
    },
  }),

  route({
    method: 'POST',
    url: '/api/auth/forgot-password',
    auth: 'public',
    body: forgotPasswordBody,
    rateLimit: { max: 5, timeWindow: '15 minutes' }, // per IP. PROPOSED.
    async handler(ctx) {
      const { trx, tenant, deps, body } = ctx;
      const user = await trx
        .selectFrom('app_user')
        .select(['id', 'email', 'full_name'])
        .where('tenant_id', '=', tenant.id)
        .where('email', '=', body.email)
        .where('is_active', '=', true)
        .where('email_verified_at', 'is not', null)
        .executeTakeFirst();
      if (user) {
        // Only the newest reset link works.
        await trx
          .updateTable('auth_token')
          .set({ used_at: sql<Date>`now()` })
          .where('tenant_id', '=', tenant.id)
          .where('user_id', '=', user.id)
          .where('purpose', '=', 'reset')
          .where('used_at', 'is', null)
          .execute();
        const { token, hash } = newOneTimeToken();
        await trx
          .insertInto('auth_token')
          .values({
            tenant_id: tenant.id,
            user_id: user.id,
            purpose: 'reset',
            token_hash: hash,
            expires_at: sql<Date>`now() + make_interval(mins => ${deps.config.resetTokenTtlMin})`,
          })
          .execute();
        await writeAs(ctx, user.id, 'auth.reset_requested');
        const link = webUrl(deps.config, tenant.subdomain, `/reset-password?token=${token}`);
        ctx.afterCommit(() =>
          deps.mailer.send({
            to: user.email,
            subject: `Reset your ${tenant.companyName} password`,
            text: `Hello ${user.full_name},\n\nUse this link within ${deps.config.resetTokenTtlMin} minutes to choose a new password:\n${link}\n\nIf you did not ask for this, ignore this email.`,
          }),
        );
      }
      // Same answer whether or not the email exists.
      ctx.status(202);
      return { ok: true, message: 'If that email belongs to an account here, a reset link is on its way.' };
    },
  }),

  route({
    method: 'POST',
    url: '/api/auth/reset-password',
    auth: 'public',
    body: setPasswordBody,
    rateLimit: { max: 10, timeWindow: '15 minutes' },
    handler: (ctx) => consumeTokenAndSetPassword(ctx, 'reset'),
  }),

  route({
    method: 'POST',
    url: '/api/auth/accept-invite',
    auth: 'public',
    body: setPasswordBody,
    rateLimit: { max: 10, timeWindow: '15 minutes' },
    handler: (ctx) => consumeTokenAndSetPassword(ctx, 'invite'),
  }),

  route({
    method: 'POST',
    url: '/api/auth/change-password',
    auth: 'user',
    permission: 'signed-in',
    body: changePasswordBody,
    rateLimit: { max: 10, timeWindow: '15 minutes' },
    async handler(ctx) {
      const { trx, tenant, deps, body, user } = ctx;
      const row = await trx
        .selectFrom('app_user')
        .select(['password_hash'])
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', user!.id)
        .executeTakeFirstOrThrow();
      if (!(await deps.passwords.verify(row.password_hash, body.currentPassword))) {
        throw badRequest('Current password is incorrect.');
      }
      await trx
        .updateTable('app_user')
        .set({
          password_hash: await deps.passwords.hash(body.newPassword),
          token_version: sql<number>`token_version + 1`,
        })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', user!.id)
        .execute();
      await revokeAllSessions(trx, tenant.id, user!.id);
      await ctx.audit({ action: 'auth.password_change', entityType: 'app_user', entityId: user!.id });
      // Other devices are signed out; this device gets a fresh session.
      const family = randomUUID();
      const refresh = await startSession(ctx, family, user!.id);
      setRefreshCookie(ctx, refresh);
      return sessionPayload(ctx, user!.id, family, idleLimitSec(deps.config));
    },
  }),

  route({
    // D-83 heartbeat. The web app calls this at most once a minute, and ONLY after real input (click, key,
    // scroll, touch), so an unattended tab stops sending it. The wrapper does the work: it checks the
    // session is live and not idle, and (heartbeat: true) always records activity.
    method: 'POST',
    url: '/api/auth/activity',
    auth: 'user',
    permission: 'signed-in',
    allowWhenReadOnly: true,
    heartbeat: true,
    async handler(ctx) {
      ctx.status(204);
      return undefined;
    },
  }),
];
