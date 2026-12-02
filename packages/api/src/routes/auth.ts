// Authentication (docs/05 §2). D-152: one address for every business; the email is the username. Before a tenant
// is known, the routes find it from something the client cannot forge (tenant.ts): the email's candidate tenants,
// where the PASSWORD decides; the refresh cookie's row; the one-time token's row. Every read and write after that
// happens INSIDE withTenant for that tenant (ctx.inTenant), exactly as before. The same email may exist in several
// tenants: sign-in checks the password in each and lets the person choose only among those where it matched.
import { randomUUID } from 'node:crypto';
import { sql, type TenantTx } from '@ezitrd/db';
import { changePasswordBody, forgotPasswordBody, loginBody, setPasswordBody } from '@ezitrd/shared';
import { webUrl, type Config } from '../config';
import { authTokenTenant, loginTenants, resolveTenantById, sessionTenant } from '../http/tenant';
import { newOneTimeToken, sha256, signAccessToken } from '../auth/crypto';
import { endIdleSession, idleLimitSec, idleSecondsSql, revokeFamily } from '../auth/session';
import { badRequest, sessionIdle, unauthorized } from '../http/errors';
import { publicRoute, route, type Ctx, type PublicCtx, type RouteDef } from '../http/route';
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

// Host-only cookie (no Domain attribute). One address for every business (D-152), so a browser holds ONE session:
// signing in to another business replaces it. No Max-Age/Expires: a browser-session cookie, so closing the browser ends the session (D-83).
const refreshCookieOptions = (config: Config) =>
  ({ httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', path: COOKIE_PATH }) as const;

type CookieCtx = Pick<PublicCtx, 'deps' | 'setCookie' | 'clearCookie'>;

function setRefreshCookie(ctx: CookieCtx, token: string): void {
  ctx.setCookie(REFRESH_COOKIE, token, refreshCookieOptions(ctx.deps.config));
}

function clearRefreshCookie(ctx: CookieCtx): void {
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
    /** D-152: which business this session belongs to (a tab notices when another sign-in replaced it). */
    workspace: { id: ctx.tenant.id, name: ctx.tenant.companyName },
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
  if (!row) throw badRequest(LINK_INVALID);

  const user = await ctx.trx
    .selectFrom('app_user')
    .select(['id', 'is_active'])
    .where('tenant_id', '=', ctx.tenant.id)
    .where('id', '=', row.user_id)
    .executeTakeFirstOrThrow();
  if (!user.is_active) throw badRequest(LINK_INVALID);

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

/** One candidate business for a sign-in, after checking the password there (nothing changed yet). */
interface LoginCheck {
  tenantId: string;
  userId: string | null;
  /** Active, not locked, password right. */
  ok: boolean;
  reason: 'unknown_email' | 'inactive' | 'locked' | 'bad_password' | null;
}

/** Read the user with this email in ctx's tenant and check the password. Writes nothing. */
async function checkPassword(ctx: Ctx, email: string, password: string): Promise<LoginCheck> {
  const user = await ctx.trx
    .selectFrom('app_user')
    .select(['id', 'password_hash', 'is_active', 'locked_until'])
    .where('tenant_id', '=', ctx.tenant.id)
    .where('email', '=', email)
    .executeTakeFirst();
  const ok = await ctx.deps.passwords.verify(user?.password_hash ?? null, password);
  const locked = !!user?.locked_until && user.locked_until.getTime() > Date.now();
  const reason = !user ? 'unknown_email' : !user.is_active ? 'inactive' : locked ? 'locked' : !ok ? 'bad_password' : null;
  return { tenantId: ctx.tenant.id, userId: user?.id ?? null, ok: reason === null, reason };
}

/** A failed sign-in in one business: count it (bad password only) and audit it. */
async function recordLoginFailure(ctx: Ctx, check: LoginCheck, email: string): Promise<void> {
  if (check.userId && check.reason === 'bad_password') {
    // The UPDATE locks the row, so two failures at once both count.
    const row = await ctx.trx
      .updateTable('app_user')
      .set({ failed_attempts: sql<number>`failed_attempts + 1` })
      .where('tenant_id', '=', ctx.tenant.id)
      .where('id', '=', check.userId)
      .returning('failed_attempts')
      .executeTakeFirstOrThrow();
    const minutes = lockMinutes(row.failed_attempts);
    if (minutes > 0) {
      await ctx.trx
        .updateTable('app_user')
        .set({ locked_until: sql<Date>`now() + make_interval(mins => ${minutes})` })
        .where('tenant_id', '=', ctx.tenant.id)
        .where('id', '=', check.userId)
        .execute();
    }
  }
  await ctx.audit({
    action: 'auth.login_fail',
    entityType: 'app_user',
    entityId: check.userId,
    after: { email, reason: check.reason },
  });
}

/** The password matched in this business: start the session. */
async function completeLogin(ctx: Ctx, userId: string, password: string) {
  const { trx, tenant, deps } = ctx;
  const user = await trx
    .selectFrom('app_user')
    .select(['password_hash'])
    .where('tenant_id', '=', tenant.id)
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();
  await trx
    .updateTable('app_user')
    .set({
      failed_attempts: 0,
      locked_until: null,
      last_login_at: sql<Date>`now()`,
      ...(deps.passwords.needsRehash(user.password_hash) ? { password_hash: await deps.passwords.hash(password) } : {}),
    })
    .where('tenant_id', '=', tenant.id)
    .where('id', '=', userId)
    .execute();
  const family = randomUUID();
  const refresh = await startSession(ctx, family, userId);
  await writeAs(ctx, userId, 'auth.login');
  setRefreshCookie(ctx, refresh);
  return sessionPayload(ctx, userId, family, idleLimitSec(deps.config));
}

/** Refresh, inside the refresh token's own tenant. */
async function refreshIn(ctx: Ctx, presented: string) {
  const { trx, tenant, deps } = ctx;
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
    await endIdleSession(trx, { tenantId: tenant.id, userId: session.user_id, ip: ctx.ip }, session.family_id);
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
}

/** Forgot password inside one business: a new reset link (only the newest works), emailed after COMMIT. */
async function sendResetLink(ctx: Ctx, email: string): Promise<void> {
  const { trx, tenant, deps } = ctx;
  const user = await trx
    .selectFrom('app_user')
    .select(['id', 'email', 'full_name'])
    .where('tenant_id', '=', tenant.id)
    .where('email', '=', email)
    .where('is_active', '=', true)
    .where('email_verified_at', 'is not', null)
    .executeTakeFirst();
  if (!user) return;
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
  // The token alone tells the server which business this is (D-152).
  const link = webUrl(deps.config, `/reset-password?token=${token}`);
  ctx.afterCommit(() =>
    deps.mailer.send({
      to: user.email,
      subject: `Reset your ${tenant.companyName} password`,
      text: `Hello ${user.full_name},\n\nUse this link within ${deps.config.resetTokenTtlMin} minutes to choose a new password for ${tenant.companyName}:\n${link}\n\nIf you did not ask for this, ignore this email.`,
    }),
  );
}

const LINK_INVALID = 'This link is invalid or has expired. Ask for a new one.';

/** Reset password / accept invite: the token's own row names the business. */
async function setPasswordFromLink(
  p: PublicCtx<unknown, unknown, { token: string; password: string }>,
  purpose: 'reset' | 'invite',
) {
  const tenantId = await authTokenTenant(p.deps.db, sha256(p.body.token), purpose);
  if (!tenantId) throw badRequest(LINK_INVALID);
  return p.inTenant(tenantId, (ctx) => consumeTokenAndSetPassword(ctx, purpose));
}

export const authRoutes: RouteDef[] = [
  publicRoute({
    method: 'POST',
    url: '/api/auth/login',
    auth: 'public',
    allowWhenReadOnly: true,
    body: loginBody,
    rateLimit: { max: 10, timeWindow: '1 minute' }, // per IP. PROPOSED.
    async handler(p) {
      const { deps, body } = p;
      // A choice from "choose a business" only narrows the candidates; the password is checked again there.
      const candidates = await loginTenants(deps.db, body.email, body.workspaceId);

      // 1. Check the password in each candidate business, changing nothing yet.
      const checks: LoginCheck[] = [];
      for (const tenantId of candidates) {
        checks.push(await p.inTenant(tenantId, (ctx) => checkPassword(ctx, body.email, body.password)));
      }
      // Unknown email: still one Argon2 verification, so the answer takes as long as a wrong password.
      if (candidates.length === 0) await deps.passwords.verify(null, body.password);

      const matches = checks.filter((c) => c.ok);
      if (matches.length === 0) {
        // 2a. Wrong everywhere: count and audit it in each business that has this email. A password that is right
        // in one business never counts as a failure in another (same person, two businesses).
        for (const c of checks) await p.inTenant(c.tenantId, (ctx) => recordLoginFailure(ctx, c, body.email));
        // Same response for every failure reason. Returned (not thrown).
        p.status(401);
        return GENERIC_LOGIN_ERROR;
      }
      if (matches.length > 1) {
        // 2b. The same email and password open several businesses: the person chooses. Only those names are shown,
        // and only after the password was right.
        const choices = [];
        for (const m of matches) {
          const t = await resolveTenantById(deps.db, m.tenantId);
          if (t) choices.push({ id: t.id, name: t.companyName });
        }
        return { chooseWorkspace: choices.sort((a, b) => a.name.localeCompare(b.name)) };
      }
      // 2c. Exactly one: signed in.
      const m = matches[0]!;
      return p.inTenant(m.tenantId, (ctx) => completeLogin(ctx, m.userId!, body.password));
    },
  }),

  publicRoute({
    method: 'POST',
    url: '/api/auth/refresh',
    auth: 'public',
    allowWhenReadOnly: true,
    // Per IP. Every full page load refreshes once, and an office of many users shares one IP, so this only stops
    // floods; guessing a 32-byte refresh token is not feasible anyway (D-122).
    rateLimit: { max: 300, timeWindow: '1 minute' },
    async handler(p) {
      const presented = p.cookie(REFRESH_COOKIE);
      if (!presented) throw unauthorized();
      const tenantId = await sessionTenant(p.deps.db, sha256(presented));
      if (!tenantId) {
        clearRefreshCookie(p);
        throw unauthorized();
      }
      return p.inTenant(tenantId, (ctx) => refreshIn(ctx, presented));
    },
  }),

  publicRoute({
    method: 'POST',
    url: '/api/auth/logout',
    auth: 'public',
    allowWhenReadOnly: true,
    async handler(p) {
      const presented = p.cookie(REFRESH_COOKIE);
      const tenantId = presented ? await sessionTenant(p.deps.db, sha256(presented)) : null;
      if (presented && tenantId) {
        await p.inTenant(tenantId, async (ctx) => {
          const s = await ctx.trx
            .selectFrom('user_session')
            .select(['family_id', 'user_id'])
            .where('tenant_id', '=', ctx.tenant.id)
            .where('refresh_hash', '=', sha256(presented))
            .executeTakeFirst();
          // Audit only a real sign-out (not a session that already ended, e.g. by the idle timeout).
          if (s && (await revokeFamily(ctx.trx, ctx.tenant.id, s.family_id)) > 0) {
            await writeAs(ctx, s.user_id, 'auth.logout');
          }
        });
      }
      clearRefreshCookie(p);
      return { ok: true };
    },
  }),

  publicRoute({
    method: 'POST',
    url: '/api/auth/forgot-password',
    auth: 'public',
    // Allowed while read-only (D-152): a business whose trial ended must still be able to sign in and export.
    allowWhenReadOnly: true,
    body: forgotPasswordBody,
    rateLimit: { max: 5, timeWindow: '15 minutes' }, // per IP. PROPOSED.
    async handler(p) {
      // One email per business this address belongs to; each link names its own business (D-152).
      for (const tenantId of await loginTenants(p.deps.db, p.body.email)) {
        await p.inTenant(tenantId, (ctx) => sendResetLink(ctx, p.body.email));
      }
      // Same answer whether or not the email exists.
      p.status(202);
      return { ok: true, message: 'If that email belongs to an account, a reset link is on its way.' };
    },
  }),

  publicRoute({
    method: 'POST',
    url: '/api/auth/reset-password',
    auth: 'public',
    allowWhenReadOnly: true,
    body: setPasswordBody,
    rateLimit: { max: 10, timeWindow: '15 minutes' },
    handler: (p) => setPasswordFromLink(p, 'reset'),
  }),

  publicRoute({
    method: 'POST',
    url: '/api/auth/accept-invite',
    auth: 'public',
    allowWhenReadOnly: true,
    body: setPasswordBody,
    rateLimit: { max: 10, timeWindow: '15 minutes' },
    handler: (p) => setPasswordFromLink(p, 'invite'),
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
