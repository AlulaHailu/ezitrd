// The platform admin console API, /api/admin/* (D-153, docs/plans/platform-admin.md §4). handle.ts sends every path
// under /api/admin/ here. It is separate from the business routes on purpose: its own accounts (platform_admin), its
// own token secret and audience, its own cookie, its own audit log, and the PLATFORM database connection only.
//
//   sign-in:  POST auth/login   email + password  -> { step: 'code', challenge }   (no session yet)
//             POST auth/verify  challenge + 6-digit authenticator code (or a recovery code) -> session
//   session:  access token (15 min, Bearer) + rotating refresh cookie; idle 15 min, 8 h at most (server-checked)
//   setup:    POST auth/setup/start|finish with the one-time link token: password + authenticator + recovery codes
//   routes:   GET me, GET staff (owner only) ... more screens follow in steps 3-5
// Off (404 everywhere) unless PLATFORM_JWT_SECRET and PLATFORM_TOTP_KEY are set.
import { randomBytes } from 'node:crypto';
import { sql, withPlatform, type PlatformDb, type PlatformTx } from '@ezitrd/db';
import type { Logger } from 'pino';
import { z } from 'zod';
import { newOneTimeToken, sha256, type Passwords } from '../../auth/crypto';
import type { Config } from '../../config';
import { readBody } from '../../http/body';
import { clearCookieHeader, parseCookies, setCookieHeader } from '../../http/cookies';
import { HttpError } from '../../http/errors';
import { applySecurityHeaders } from '../../http/headers';
import { RateLimiter } from '../../http/rate-limit';
import type { Mailer } from '../../services/mail';
import { evaluate, gatherFacts } from '../ops-check';
import { openPlatformDb } from '../tenants';
import { activatePlan, SignupError } from '../signup';
import {
  addNote,
  changePlan,
  changeStatus,
  discardSignup,
  extendTrial,
  finishNote,
  listNotes,
  recordBusinessPayment,
  resendInvite,
  resendSignup,
  sendResetEmail,
  unlockUser,
  voidBusinessPayment,
  type Actor,
  type Outbox,
} from './actions';
import { writePlatformAudit, type StaffRole } from './accounts';
import {
  addHoliday,
  getSettings,
  incomeReport,
  inviteStaff,
  listPlans,
  MoneyError,
  paymentsCsv,
  removeHoliday,
  saveSettings,
  savePlan,
  saveTaxDefault,
  setStaffActive,
} from './money';
import {
  auditLog,
  BUSINESS_VIEWS,
  businessDetail,
  businessList,
  overview,
  signupLists,
  type AttentionItem,
} from './read';
import { openSupportView, renewSupportView, supportGrantOf } from './support';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from './totp';
import {
  ACCESS_TTL_SEC,
  decryptSecret,
  encryptSecret,
  signAccess,
  signChallenge,
  verifyAccess,
  verifyChallenge,
} from './tokens';

export type AdminHandler = (request: Request, ip: string | null) => Promise<Response>;

export interface AdminDeps {
  config: Config;
  mailer: Mailer;
  passwords: Passwords;
  logger?: Logger | null;
  /** Tests pass their own; the live server opens a 2-connection pool on first use. */
  platform?: PlatformDb;
  /** Unix milliseconds for authenticator codes; tests move it on one step per code. Default: the real clock. */
  clock?: () => number;
}

const IDLE_SEC = 15 * 60; // as D-83 for businesses
const MAX_SESSION_HOURS = 8;
const LOCK_AFTER = 5;
const LOCK_MINUTES = 15;
const ACTIVITY_THROTTLE_SEC = 60;
const BODY_LIMIT = 16 * 1024;
const RECOVERY_CODES = 10;

/** Per-IP limits (in memory, one process: as the business side). Attempts, not only failures. */
// ADMIN_LOGIN_LIMIT (default 10 per 15 min) exists only so the browser tests can sign in many times; never set it live.
const LOGIN_MAX = Number(process.env.ADMIN_LOGIN_LIMIT) || 10;
const LIMITS: Record<string, { max: number; windowMs: number }> = {
  'POST /api/admin/auth/login': { max: LOGIN_MAX, windowMs: 15 * 60_000 },
  'POST /api/admin/auth/verify': { max: LOGIN_MAX, windowMs: 15 * 60_000 },
  'POST /api/admin/auth/refresh': { max: 120, windowMs: 60_000 },
  'POST /api/admin/auth/setup/start': { max: 20, windowMs: 3_600_000 },
  'POST /api/admin/auth/setup/finish': { max: 20, windowMs: 3_600_000 },
  'POST /api/admin/support/renew': { max: 60, windowMs: 60_000 },
};

const emailField = z.string().trim().min(3).max(254);
const loginBody = z.object({ email: emailField, password: z.string().min(1).max(128) });
const verifyBody = z.object({ challenge: z.string().min(20).max(2000), code: z.string().min(6).max(40) });
const setupStartBody = z.object({ token: z.string().min(20).max(200) });
const setupFinishBody = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(12, 'At least 12 characters').max(128, 'At most 128 characters'),
  code: z.string().min(6).max(12),
});

const NOT_FOUND = new HttpError(404, 'NOT_FOUND', 'Not found');
const BAD_LOGIN = new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
const BAD_CODE = new HttpError(401, 'INVALID_CODE', 'The code is not correct.');
const LOCKED = new HttpError(429, 'LOCKED', 'Too many failed attempts. Try again in 15 minutes.');
const BAD_LINK = new HttpError(
  410,
  'LINK_INVALID',
  'This link is not valid or has expired. Ask the owner for a new one.',
);
const UNAUTH = new HttpError(401, 'UNAUTHORIZED', 'Please sign in');
const IDLE = new HttpError(
  401,
  'SESSION_IDLE',
  `You were signed out after ${IDLE_SEC / 60} minutes of inactivity.`,
);

/** The characters of a recovery code: no 0/o/1/l/i, easy to read aloud and type. */
const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const newRecoveryCode = () => {
  const b = randomBytes(10);
  const ch = (i: number) => RC_ALPHABET[b[i]! % RC_ALPHABET.length];
  return `${[0, 1, 2, 3, 4].map(ch).join('')}-${[5, 6, 7, 8, 9].map(ch).join('')}`;
};
/** Typed codes are compared without case, spaces or dashes. */
const normaliseRecovery = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function json(status: number, body: unknown, headers = new Headers()): Response {
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('x-robots-tag', 'noindex, nofollow');
  return new Response(JSON.stringify(body), { status, headers: applySecurityHeaders(headers) });
}
const errorBody = (e: HttpError) => ({ error: { code: e.code, message: e.message, details: e.details } });

interface AdminRow {
  id: string;
  email: string;
  full_name: string;
  role: string;
}
const publicAdmin = (a: AdminRow) => ({
  id: a.id,
  email: a.email,
  fullName: a.full_name,
  role: a.role as StaffRole,
});

export function createAdminHandler(deps: AdminDeps): AdminHandler {
  const { config } = deps;
  const limiter = new RateLimiter();
  let platform = deps.platform ?? null;
  const db = () => (platform ??= openPlatformDb(config, 2));
  const clock = deps.clock ?? Date.now;
  const log = deps.logger ?? null;

  const cookieName = config.cookieSecure ? '__Secure-ezitrd_admin_rt' : 'ezitrd_admin_rt';
  const cookieOptions = {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'strict',
    path: '/api/admin/auth',
  } as const;

  interface Out {
    status: number;
    body?: unknown;
    cookies?: string[];
    headers?: Record<string, string>;
  }
  const ok = (body: unknown, extra: Partial<Out> = {}): Out => ({ status: 200, body, ...extra });

  // ---------------------------------------------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------------------------------------------
  async function startSession(
    trx: PlatformTx,
    adminId: string,
    ctx: { ip: string | null; ua: string },
    keep?: { familyId: string; expiresAt: Date; lastActivityAt: Date },
  ) {
    const { token, hash } = newOneTimeToken();
    const familyId = keep?.familyId ?? crypto.randomUUID();
    await trx
      .insertInto('platform_session')
      .values({
        admin_id: adminId,
        family_id: familyId,
        refresh_hash: hash,
        ip: ctx.ip,
        user_agent: ctx.ua.slice(0, 300),
        expires_at: keep?.expiresAt ?? sql<Date>`now() + make_interval(hours => ${MAX_SESSION_HOURS})`,
        ...(keep ? { last_activity_at: keep.lastActivityAt } : {}),
      })
      .execute();
    return { refreshToken: token, familyId };
  }

  async function sessionOut(
    admin: AdminRow,
    familyId: string,
    refreshToken: string,
    idleRemainingSec: number,
  ): Promise<Out> {
    const accessToken = await signAccess(config.platformAdmin!.jwtSecret, admin.id, familyId);
    return ok(
      { accessToken, expiresIn: ACCESS_TTL_SEC, idleRemainingSec, admin: publicAdmin(admin) },
      { cookies: [setCookieHeader(cookieName, refreshToken, cookieOptions)] },
    );
  }

  /** Counts a failed password or code. At LOCK_AFTER the account is locked for LOCK_MINUTES. Returns true if it locked. */
  async function recordFailure(
    adminId: string,
    email: string,
    ip: string | null,
    why: string,
  ): Promise<boolean> {
    const locked = await withPlatform(db(), async (trx) => {
      const r = await trx
        .updateTable('platform_admin')
        .set({ failed_count: sql<number>`failed_count + 1` })
        .where('id', '=', adminId)
        .returning('failed_count')
        .executeTakeFirstOrThrow();
      await writePlatformAudit(trx, { adminId, email, action: why, ip });
      if (r.failed_count < LOCK_AFTER) return false;
      await trx
        .updateTable('platform_admin')
        .set({ failed_count: 0, locked_until: sql<Date>`now() + make_interval(mins => ${LOCK_MINUTES})` })
        .where('id', '=', adminId)
        .execute();
      await writePlatformAudit(trx, {
        adminId,
        email,
        action: 'locked',
        ip,
        after: { minutes: LOCK_MINUTES },
      });
      return true;
    });
    if (locked && config.ops.alertEmail) {
      try {
        await deps.mailer.send({
          to: config.ops.alertEmail,
          subject: 'EziTrd Admin: an account was locked',
          text: `The console account ${email} was locked for ${LOCK_MINUTES} minutes after ${LOCK_AFTER} failed sign-in attempts.\nIP: ${ip ?? 'unknown'}\nIf this was not the account holder, someone is guessing the password or the code.`,
        });
      } catch (e) {
        log?.error({ err: e }, 'after-commit task failed');
      }
    }
    return locked;
  }

  const isLocked = (a: { locked_until: Date | null }) =>
    !!a.locked_until && a.locked_until.getTime() > Date.now();

  // ---------------------------------------------------------------------------------------------------------------
  // sign-in
  // ---------------------------------------------------------------------------------------------------------------
  async function login(body: unknown, ip: string | null): Promise<Out> {
    const p = loginBody.safeParse(body);
    if (!p.success) throw BAD_LOGIN;
    const { email, password } = p.data;
    const admin = await db()
      .selectFrom('platform_admin')
      .select([
        'id',
        'email',
        'full_name',
        'role',
        'password_hash',
        'totp_enabled_at',
        'locked_until',
        'is_active',
      ])
      .where('email', '=', email)
      .executeTakeFirst();
    if (!admin || !admin.is_active) {
      await deps.passwords.verify(null, password); // as slow as a real check, so the answer does not tell
      await withPlatform(db(), (trx) => writePlatformAudit(trx, { email, action: 'login_failed', ip }));
      throw BAD_LOGIN;
    }
    if (isLocked(admin)) {
      await withPlatform(db(), (trx) =>
        writePlatformAudit(trx, { adminId: admin.id, email, action: 'login_blocked', ip }),
      );
      throw LOCKED;
    }
    const good = await deps.passwords.verify(admin.password_hash, password);
    // No authenticator yet = no way in, whatever the password says (the setup link is the only way to get one).
    if (!good || !admin.totp_enabled_at) {
      const locked = await recordFailure(admin.id, email, ip, 'login_failed');
      throw locked ? LOCKED : BAD_LOGIN;
    }
    await withPlatform(db(), (trx) =>
      writePlatformAudit(trx, { adminId: admin.id, email, action: 'login_password_ok', ip }),
    );
    return ok({ step: 'code', challenge: await signChallenge(config.platformAdmin!.jwtSecret, admin.id) });
  }

  async function verifyCode(body: unknown, ip: string | null, ua: string): Promise<Out> {
    const p = verifyBody.safeParse(body);
    if (!p.success) throw BAD_CODE;
    const ch = await verifyChallenge(config.platformAdmin!.jwtSecret, p.data.challenge);
    if (!ch) throw new HttpError(401, 'CHALLENGE_EXPIRED', 'Start the sign-in again.');
    const admin = await db()
      .selectFrom('platform_admin')
      .select([
        'id',
        'email',
        'full_name',
        'role',
        'totp_secret',
        'totp_enabled_at',
        'totp_last_step',
        'locked_until',
        'is_active',
      ])
      .where('id', '=', ch.adminId)
      .executeTakeFirst();
    if (!admin || !admin.is_active || !admin.totp_enabled_at || !admin.totp_secret)
      throw new HttpError(401, 'CHALLENGE_EXPIRED', 'Start the sign-in again.');
    if (isLocked(admin)) throw LOCKED;

    const typed = p.data.code.trim();
    let method: 'totp' | 'recovery' | null = null;
    if (/^[\d\s]{6,8}$/.test(typed)) {
      const secret = decryptSecret(config.platformAdmin!.totpKey, admin.totp_secret);
      const last = admin.totp_last_step === null ? null : Number(admin.totp_last_step);
      const step = verifyTotp(secret, typed, clock() / 1000, last);
      if (step !== null) {
        // Compare-and-set: two requests with the same code cannot both pass.
        const r = await db()
          .updateTable('platform_admin')
          .set({ totp_last_step: String(step) })
          .where('id', '=', admin.id)
          .where((eb) => eb.or([eb('totp_last_step', 'is', null), eb('totp_last_step', '<', String(step))]))
          .executeTakeFirst();
        if (Number(r.numUpdatedRows) === 1) method = 'totp';
      }
    } else {
      const r = await db()
        .updateTable('platform_recovery_code')
        .set({ used_at: sql<Date>`now()` })
        .where('admin_id', '=', admin.id)
        .where('code_hash', '=', sha256(normaliseRecovery(typed)))
        .where('used_at', 'is', null)
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 1) method = 'recovery';
    }
    if (!method) {
      const locked = await recordFailure(admin.id, admin.email, ip, 'login_code_failed');
      throw locked ? LOCKED : BAD_CODE;
    }

    return withPlatform(db(), async (trx) => {
      await trx
        .updateTable('platform_admin')
        .set({ failed_count: 0, last_sign_in_at: sql<Date>`now()` })
        .where('id', '=', admin.id)
        .execute();
      const s = await startSession(trx, admin.id, { ip, ua });
      await writePlatformAudit(trx, {
        adminId: admin.id,
        email: admin.email,
        action: 'login_ok',
        ip,
        after: { method },
      });
      return sessionOut(admin, s.familyId, s.refreshToken, IDLE_SEC);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // session: refresh, sign-out, per-request check
  // ---------------------------------------------------------------------------------------------------------------
  type Verdict = { out: Out } | { error: HttpError };

  async function refresh(cookie: string | undefined, ip: string | null, ua: string): Promise<Out> {
    if (!cookie) throw UNAUTH;
    const hash = sha256(cookie);
    const verdict: Verdict = await withPlatform(db(), async (trx): Promise<Verdict> => {
      const row = await trx
        .selectFrom('platform_session')
        .select([
          'id',
          'admin_id',
          'family_id',
          'revoked_at',
          'expires_at',
          'last_activity_at',
          sql<boolean>`expires_at <= now()`.as('expired'),
          sql<number>`extract(epoch FROM now() - last_activity_at)::float8`.as('idle_sec'),
        ])
        .where('refresh_hash', '=', hash)
        .forUpdate()
        .executeTakeFirst();
      if (!row) return { error: UNAUTH };
      const revokeFamily = () =>
        trx
          .updateTable('platform_session')
          .set({ revoked_at: sql<Date>`now()` })
          .where('family_id', '=', row.family_id)
          .where('revoked_at', 'is', null)
          .execute();
      const admin = await trx
        .selectFrom('platform_admin')
        .select(['id', 'email', 'full_name', 'role', 'is_active'])
        .where('id', '=', row.admin_id)
        .executeTakeFirstOrThrow();
      if (row.revoked_at) {
        // An old refresh token again: someone has a copy. End the whole session.
        await revokeFamily();
        await writePlatformAudit(trx, { adminId: admin.id, email: admin.email, action: 'session_reuse', ip });
        return { error: UNAUTH };
      }
      if (row.expired || !admin.is_active) {
        await revokeFamily();
        return { error: UNAUTH };
      }
      if (row.idle_sec > IDLE_SEC) {
        await revokeFamily();
        await writePlatformAudit(trx, { adminId: admin.id, email: admin.email, action: 'idle_timeout', ip });
        return { error: IDLE };
      }
      await trx
        .updateTable('platform_session')
        .set({ revoked_at: sql<Date>`now()` })
        .where('id', '=', row.id)
        .execute();
      // A refresh is not activity: the new row keeps the old row's last activity and the old 8 h limit.
      const s = await startSession(
        trx,
        admin.id,
        { ip, ua },
        {
          familyId: row.family_id,
          expiresAt: row.expires_at,
          lastActivityAt: row.last_activity_at,
        },
      );
      return {
        out: await sessionOut(admin, s.familyId, s.refreshToken, Math.floor(IDLE_SEC - row.idle_sec)),
      };
    });
    if ('error' in verdict) {
      // The cookie is dead: tell the browser to drop it.
      const e = verdict.error;
      return {
        status: e.status,
        body: errorBody(e),
        cookies: [clearCookieHeader(cookieName, cookieOptions)],
      };
    }
    return verdict.out;
  }

  async function logout(cookie: string | undefined, ip: string | null): Promise<Out> {
    if (cookie) {
      await withPlatform(db(), async (trx) => {
        const row = await trx
          .selectFrom('platform_session as s')
          .innerJoin('platform_admin as a', 'a.id', 's.admin_id')
          .select(['s.family_id', 'a.id', 'a.email'])
          .where('s.refresh_hash', '=', sha256(cookie))
          .executeTakeFirst();
        if (!row) return;
        await trx
          .updateTable('platform_session')
          .set({ revoked_at: sql<Date>`now()` })
          .where('family_id', '=', row.family_id)
          .where('revoked_at', 'is', null)
          .execute();
        await writePlatformAudit(trx, { adminId: row.id, email: row.email, action: 'logout', ip });
      });
    }
    return { status: 204, cookies: [clearCookieHeader(cookieName, cookieOptions)] };
  }

  interface Authed {
    admin: AdminRow;
    idleRemainingSec: number;
  }

  /** Every signed-in request: valid console token, live session, active person, not idle. Touches last activity. */
  async function authenticate(request: Request, ip: string | null, always = false): Promise<Authed> {
    const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '');
    if (!m) throw UNAUTH;
    const claims = await verifyAccess(config.platformAdmin!.jwtSecret, m[1]!);
    if (!claims) throw UNAUTH;
    const row = await db()
      .selectFrom('platform_session as s')
      .innerJoin('platform_admin as a', 'a.id', 's.admin_id')
      .select([
        'a.id',
        'a.email',
        'a.full_name',
        'a.role',
        sql<number>`extract(epoch FROM now() - s.last_activity_at)::float8`.as('idle_sec'),
      ])
      .where('s.family_id', '=', claims.sid)
      .where('s.admin_id', '=', claims.adminId)
      .where('s.revoked_at', 'is', null)
      .where('s.expires_at', '>', sql<Date>`now()`)
      .where('a.is_active', '=', true)
      .executeTakeFirst();
    if (!row) throw UNAUTH;
    if (row.idle_sec > IDLE_SEC) {
      await withPlatform(db(), async (trx) => {
        await trx
          .updateTable('platform_session')
          .set({ revoked_at: sql<Date>`now()` })
          .where('family_id', '=', claims.sid)
          .where('revoked_at', 'is', null)
          .execute();
        await writePlatformAudit(trx, { adminId: row.id, email: row.email, action: 'idle_timeout', ip });
      });
      throw IDLE;
    }
    let remaining = Math.floor(IDLE_SEC - row.idle_sec);
    if (always || row.idle_sec >= ACTIVITY_THROTTLE_SEC) {
      await db()
        .updateTable('platform_session')
        .set({ last_activity_at: sql<Date>`now()` })
        .where('family_id', '=', claims.sid)
        .where('revoked_at', 'is', null)
        .execute();
      remaining = IDLE_SEC;
    }
    return { admin: row, idleRemainingSec: remaining };
  }

  function requireRole(a: Authed, ...roles: StaffRole[]): void {
    if (!roles.includes(a.admin.role as StaffRole))
      throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to do this');
  }

  // ---------------------------------------------------------------------------------------------------------------
  // setup link
  // ---------------------------------------------------------------------------------------------------------------
  async function setupAccount(token: string) {
    const row = await db()
      .selectFrom('platform_admin')
      .select(['id', 'email', 'full_name', 'totp_secret'])
      .where('setup_token_hash', '=', sha256(token))
      .where('setup_expires_at', '>', sql<Date>`now()`)
      .where('is_active', '=', true)
      .where('totp_enabled_at', 'is', null)
      .executeTakeFirst();
    if (!row) throw BAD_LINK;
    return row;
  }

  async function setupStart(body: unknown): Promise<Out> {
    const p = setupStartBody.safeParse(body);
    if (!p.success) throw BAD_LINK;
    let row = await setupAccount(p.data.token);
    if (!row.totp_secret) {
      await db()
        .updateTable('platform_admin')
        .set({ totp_secret: encryptSecret(config.platformAdmin!.totpKey, newTotpSecret()) })
        .where('id', '=', row.id)
        .where('totp_secret', 'is', null)
        .execute();
      row = await setupAccount(p.data.token); // re-read: if two requests raced, both now see the one stored secret
    }
    const secret = decryptSecret(config.platformAdmin!.totpKey, row.totp_secret!);
    return ok({
      email: row.email,
      fullName: row.full_name,
      secret: base32Encode(secret),
      otpauthUri: otpauthUri(secret, row.email),
    });
  }

  async function setupFinish(body: unknown, ip: string | null): Promise<Out> {
    const p = setupFinishBody.safeParse(body);
    if (!p.success) {
      const issue = p.error.issues[0]!;
      if (issue.path[0] === 'token') throw BAD_LINK;
      throw new HttpError(422, 'VALIDATION', issue.message);
    }
    const row = await setupAccount(p.data.token);
    if (!row.totp_secret) throw BAD_LINK; // "start" was never opened
    const secret = decryptSecret(config.platformAdmin!.totpKey, row.totp_secret);
    const step = verifyTotp(secret, p.data.code, clock() / 1000, null);
    if (step === null)
      throw new HttpError(
        422,
        'INVALID_CODE',
        'The code is not correct. Check the 6 digits in your authenticator app.',
      );
    const passwordHash = await deps.passwords.hash(p.data.password);
    const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    await withPlatform(db(), async (trx) => {
      const r = await trx
        .updateTable('platform_admin')
        .set({
          password_hash: passwordHash,
          totp_enabled_at: sql<Date>`now()`,
          totp_last_step: String(step),
          setup_token_hash: null,
          setup_expires_at: null,
          failed_count: 0,
          locked_until: null,
        })
        .where('id', '=', row.id)
        .where('setup_token_hash', '=', sha256(p.data.token)) // once: a second request with the link finds it gone
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) !== 1) throw BAD_LINK;
      await trx
        .insertInto('platform_recovery_code')
        .values(codes.map((c) => ({ admin_id: row.id, code_hash: sha256(normaliseRecovery(c)) })))
        .execute();
      await writePlatformAudit(trx, { adminId: row.id, email: row.email, action: 'setup_done', ip });
    });
    return ok({ recoveryCodes: codes });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // routes
  // ---------------------------------------------------------------------------------------------------------------
  async function route(request: Request, ip: string | null): Promise<Out> {
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;
    const cookie = parseCookies(request.headers.get('cookie'))[cookieName];
    const ua = request.headers.get('user-agent') ?? '';
    const body = request.method === 'POST' ? await readBody(request, BODY_LIMIT) : undefined;

    switch (key) {
      case 'POST /api/admin/auth/login':
        return login(body, ip);
      case 'POST /api/admin/auth/verify':
        return verifyCode(body, ip, ua);
      case 'POST /api/admin/auth/refresh':
        return refresh(cookie, ip, ua);
      case 'POST /api/admin/auth/logout':
        return logout(cookie, ip);
      case 'POST /api/admin/auth/setup/start':
        return setupStart(body);
      case 'POST /api/admin/auth/setup/finish':
        return setupFinish(body, ip);
      case 'POST /api/admin/auth/activity': {
        const a = await authenticate(request, ip, true);
        return { status: 204, headers: { 'x-session-idle-remaining': String(a.idleRemainingSec) } };
      }
      case 'GET /api/admin/me': {
        const a = await authenticate(request, ip);
        return ok(publicAdmin(a.admin), {
          headers: { 'x-session-idle-remaining': String(a.idleRemainingSec) },
        });
      }
      case 'GET /api/admin/staff': {
        const a = await authenticate(request, ip);
        requireRole(a, 'owner');
        const rows = await db()
          .selectFrom('platform_admin')
          .select([
            'id',
            'email',
            'full_name',
            'role',
            'is_active',
            'totp_enabled_at',
            'last_sign_in_at',
            'created_at',
          ])
          .orderBy('created_at')
          .execute();
        return ok(
          {
            staff: rows.map((r) => ({
              id: r.id,
              email: r.email,
              fullName: r.full_name,
              role: r.role,
              active: r.is_active,
              twoStepOn: r.totp_enabled_at !== null,
              lastSignInAt: r.last_sign_in_at,
              createdAt: r.created_at,
            })),
          },
          { headers: { 'x-session-idle-remaining': String(a.idleRemainingSec) } },
        );
      }
      case 'POST /api/admin/support/renew': {
        // D-153 step 7: the support tab renews its own token; the token is the credential (no console cookie there).
        const t = parse(z.object({ token: z.string().min(20).max(4000) }), body);
        return ok(await renewSupportView(db(), config, t.token, ip));
      }
      default: {
        const view = /^POST \/api\/admin\/businesses\/([^/]+)\/support-view$/.exec(key);
        if (view) {
          const a = await authenticate(request, ip);
          requireRole(a, 'owner', 'support');
          if (!uuid.safeParse(view[1]).success) throw NOT_FOUND;
          const v = await openSupportView(
            db(),
            config,
            { id: a.admin.id, name: a.admin.full_name, email: a.admin.email },
            view[1]!,
            ip,
          );
          return ok(v, { headers: { 'x-session-idle-remaining': String(a.idleRemainingSec) } });
        }
        const done = await actionRoute(request, ip, key, body);
        if (done) return done;
        const moneyOut = await moneyRoute(request, ip, key, url, body);
        if (moneyOut) return moneyOut;
        const out = await readRoute(request, ip, key, url);
        if (out) return out;
        throw NOT_FOUND;
      }
    }
  }

  // Actions (step 4). Owner: money, trial, plan, status, signups. Owner + support: notes, user help (links go to the
  // user's own address; the console never sets or sees a password).
  const uuid = z.string().uuid();
  const planBody = z.object({
    plan: z.string().min(1).max(40),
    period: z.enum(['month', 'year']),
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    amount: z.string().max(20).optional(),
    reference: z.string().max(100).nullish(),
    note: z.string().max(500).nullish(),
  });
  const statusBody = z.object({
    to: z.enum(['read_only', 'closed', 'reopen']),
    reason: z.string().max(500).optional(),
    confirmName: z.string().max(200).optional(),
  });
  const noteBody = z.object({
    body: z.string().max(2000),
    followUp: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish(),
  });
  const reasonBody = z.object({ reason: z.string().max(500).optional() });

  async function sendAfterCommit(outbox: Outbox): Promise<boolean> {
    let all = true;
    for (const m of outbox.mails) {
      try {
        await deps.mailer.send(m);
      } catch (e) {
        all = false;
        log?.error({ err: e }, 'after-commit task failed');
      }
    }
    return all;
  }
  const parse = <T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> => {
    const p = schema.safeParse(body ?? {});
    if (!p.success) throw new HttpError(422, 'VALIDATION', p.error.issues[0]?.message ?? 'Check the values');
    return p.data;
  };

  async function actionRoute(
    request: Request,
    ip: string | null,
    key: string,
    body: unknown,
  ): Promise<Out | null> {
    const m =
      /^(GET|POST) \/api\/admin\/(businesses|signups|payments|notes)\/([^/]+)(?:\/([a-z-]+))?(?:\/([^/]+)\/([a-z-]+))?$/.exec(
        key,
      );
    if (!m) return null;
    const [, method, area, id, verb, userId, userVerb] = m;
    const known =
      (area === 'businesses' && method === 'GET' && verb === 'notes' && !userId) ||
      (method === 'POST' &&
        ((area === 'businesses' &&
          ((['payment', 'extend-trial', 'change-plan', 'status', 'notes'].includes(verb ?? '') && !userId) ||
            (verb === 'users' && ['resend-invite', 'reset-email', 'unlock'].includes(userVerb ?? '')))) ||
          (area === 'signups' && ['discard', 'resend', 'activate'].includes(verb ?? '') && !userId) ||
          (area === 'payments' && verb === 'void' && !userId) ||
          (area === 'notes' && verb === 'done' && !userId)));
    if (!known) return null;
    const a = await authenticate(request, ip);
    const headers = { 'x-session-idle-remaining': String(a.idleRemainingSec) };
    if (!uuid.safeParse(id).success) throw NOT_FOUND;
    const who: Actor = { adminId: a.admin.id, email: a.admin.email, ip };
    const outbox: Outbox = { mails: [] };
    const reply = async (data: unknown): Promise<Out> => {
      const emailSent = outbox.mails.length ? await sendAfterCommit(outbox) : undefined;
      return ok({ ...(data as object), ...(emailSent === undefined ? {} : { emailSent }) }, { headers });
    };

    // support and owner
    if (area === 'businesses' && verb === 'notes') {
      if (method === 'GET') return ok({ notes: await listNotes(db(), id!) }, { headers });
      const b = parse(noteBody, body);
      return reply(await addNote(db(), who, id!, b.body, b.followUp ?? null));
    }
    if (area === 'notes') return reply((await finishNote(db(), who, id!), { done: true }));
    if (verb === 'users') {
      if (!uuid.safeParse(userId).success) throw NOT_FOUND;
      if (userVerb === 'resend-invite') await resendInvite(db(), config, who, id!, userId!, outbox);
      else if (userVerb === 'reset-email') await sendResetEmail(db(), config, who, id!, userId!, outbox);
      else await unlockUser(db(), who, id!, userId!);
      return reply({ done: true });
    }

    requireRole(a, 'owner');
    try {
      switch (verb) {
        case 'payment': {
          const b = parse(planBody, body);
          return reply(
            await recordBusinessPayment(db(), who, id!, {
              ...b,
              reference: b.reference ?? null,
              note: b.note ?? null,
            }),
          );
        }
        case 'extend-trial':
          return reply(
            await extendTrial(db(), who, id!, Number((body as { days?: unknown } | undefined)?.days)),
          );
        case 'change-plan':
          return reply(
            await changePlan(db(), who, id!, parse(z.object({ plan: z.string().min(1).max(40) }), body).plan),
          );
        case 'status':
          return reply(await changeStatus(db(), who, id!, parse(statusBody, body)));
        case 'void':
          await voidBusinessPayment(db(), who, id!, parse(reasonBody, body).reason ?? '');
          return reply({ done: true });
        case 'discard':
          await discardSignup(db(), who, id!, parse(reasonBody, body).reason ?? '');
          return reply({ done: true });
        case 'resend':
          await resendSignup(db(), config, who, id!, outbox);
          return reply({ done: true });
        default: {
          // 'activate': a confirmed paid signup whose payment arrived: the business is created active + invite
          const b = parse(
            planBody.omit({ plan: true }).extend({ plan: z.enum(['starter', 'business']) }),
            body,
          );
          const s = await db()
            .selectFrom('pending_signup')
            .select('subdomain')
            .where('id', '=', id!)
            .executeTakeFirst();
          if (!s) throw NOT_FOUND;
          const r = await activatePlan(
            db(),
            config,
            {
              workspace: s.subdomain,
              plan: b.plan,
              period: b.period,
              from: b.from,
              reference: b.reference ?? undefined,
              note: b.note ?? undefined,
              actor: who,
            },
            outbox,
          );
          return reply({ tenantId: r.tenantId, created: r.created, periodEnd: r.periodEnd });
        }
      }
    } catch (e) {
      if (e instanceof SignupError) throw new HttpError(e.status, 'SIGNUP', e.message);
      throw e;
    }
  }

  // Income, Plans, Settings, Staff (step 5). Owner only: support never sees money, prices or staff.
  const settingsBody = z.object({
    vatRegistered: z.boolean(),
    vatNumber: z.string().max(40).nullish(),
    vatFrom: z.string().max(10).nullish(),
    vatRatePct: z.string().max(10),
    vatThreshold: z.string().max(20).nullish(),
    restDay: z.number(),
    graceWorkingDays: z.number(),
  });
  const holidayBody = z.object({ day: z.string().max(10), name: z.string().max(100).optional() });
  const planPriceBody = z.object({
    priceMonthly: z.string().max(20),
    priceYearly: z.string().max(20).nullable(),
    active: z.boolean(),
  });
  const staffBody = z.object({
    email: z.string().trim().min(3).max(254),
    fullName: z.string().trim().max(120),
    role: z.enum(['owner', 'support']),
  });

  async function moneyRoute(
    request: Request,
    ip: string | null,
    key: string,
    url: URL,
    body: unknown,
  ): Promise<Out | null> {
    const plan = /^POST \/api\/admin\/plans\/([a-z0-9_-]{1,40})$/.exec(key);
    const tax = /^POST \/api\/admin\/tax-defaults\/([a-z]{1,20})$/.exec(key);
    const active = /^POST \/api\/admin\/staff\/([^/]+)\/active$/.exec(key);
    const known = [
      'GET /api/admin/income',
      'GET /api/admin/income/csv',
      'GET /api/admin/settings',
      'POST /api/admin/settings',
      'POST /api/admin/settings/holidays',
      'POST /api/admin/settings/holidays/remove',
      'GET /api/admin/plans',
      'POST /api/admin/staff',
    ];
    if (!plan && !tax && !active && !known.includes(key)) return null;
    const a = await authenticate(request, ip);
    requireRole(a, 'owner');
    const headers = { 'x-session-idle-remaining': String(a.idleRemainingSec) };
    const who = { adminId: a.admin.id, email: a.admin.email, ip };
    const now = new Date(clock());
    try {
      if (key === 'GET /api/admin/income')
        return ok(await incomeReport(db(), now, url.searchParams.get('month') ?? undefined), { headers });
      if (key === 'GET /api/admin/income/csv')
        return ok(await paymentsCsv(db(), now, url.searchParams.get('month') ?? undefined), { headers });
      if (key === 'GET /api/admin/settings') return ok(await getSettings(db()), { headers });
      if (key === 'POST /api/admin/settings')
        return ok(await saveSettings(db(), who, parse(settingsBody, body)), { headers });
      if (key === 'POST /api/admin/settings/holidays') {
        const b = parse(holidayBody, body);
        await addHoliday(db(), who, b.day, b.name ?? '');
        return ok(await getSettings(db()), { headers });
      }
      if (key === 'POST /api/admin/settings/holidays/remove') {
        await removeHoliday(db(), who, parse(holidayBody, body).day);
        return ok(await getSettings(db()), { headers });
      }
      if (key === 'GET /api/admin/plans') return ok(await listPlans(db()), { headers });
      if (plan) {
        await savePlan(db(), who, plan[1]!, parse(planPriceBody, body));
        return ok(await listPlans(db()), { headers });
      }
      if (tax) {
        await saveTaxDefault(
          db(),
          who,
          tax[1]!,
          parse(z.object({ ratePct: z.string().max(10) }), body).ratePct,
        );
        return ok(await listPlans(db()), { headers });
      }
      if (active) {
        if (!uuid.safeParse(active[1]).success) throw NOT_FOUND;
        await setStaffActive(db(), who, active[1]!, parse(z.object({ active: z.boolean() }), body).active);
        return ok({ done: true }, { headers });
      }
      // POST /api/admin/staff: invite
      const b = parse(staffBody, body);
      const made = await inviteStaff(db(), config, who, b);
      let emailSent = true;
      try {
        await deps.mailer.send({
          to: made.email,
          subject: 'Your EziTrd console account',
          text: `Hello ${b.fullName || made.email},

An EziTrd console account was made for you (${b.role}). Set your password and authenticator with this one-time link (72 hours):
${made.setupLink}

If you did not expect this, ignore this email.
`,
        });
      } catch (e) {
        emailSent = false;
        log?.error({ err: e }, 'after-commit task failed');
      }
      return ok({ adminId: made.adminId, setupLink: made.setupLink, emailSent }, { headers });
    } catch (e) {
      if (e instanceof MoneyError) throw new HttpError(e.status, 'MONEY', e.message);
      throw e;
    }
  }

  // Read screens (step 3). Money (payments, MRR, income) is for the owner role only; the audit log too.
  const listQuery = z.object({
    view: z.enum(BUSINESS_VIEWS).optional(),
    plan: z.string().max(40).optional(),
    q: z.string().max(100).optional(),
    endsSoon: z.enum(['1', 'true']).optional(),
    idle14: z.enum(['1', 'true']).optional(),
  });
  const auditQuery = z.object({
    staff: z.string().max(100).optional(),
    tenantId: z.string().uuid().optional(),
    action: z.string().max(60).optional(),
    before: z.string().datetime({ offset: true }).optional(),
  });
  const badQuery = () => new HttpError(400, 'VALIDATION', 'Some filters are not valid');

  async function readRoute(request: Request, ip: string | null, key: string, url: URL): Promise<Out | null> {
    const detail = /^GET \/api\/admin\/businesses\/([^/]+)$/.exec(key);
    const known = [
      'GET /api/admin/overview',
      'GET /api/admin/businesses',
      'GET /api/admin/signups',
      'GET /api/admin/system',
      'GET /api/admin/audit',
    ];
    if (!detail && !known.includes(key)) return null;
    const a = await authenticate(request, ip);
    const headers = { 'x-session-idle-remaining': String(a.idleRemainingSec) };
    const money = a.admin.role === 'owner';
    const now = new Date(clock());
    const q = Object.fromEntries(url.searchParams);

    if (detail) {
      if (!z.string().uuid().safeParse(detail[1]).success) throw NOT_FOUND;
      const d = await businessDetail(db(), now, detail[1]!, { money });
      if (!d) throw NOT_FOUND;
      // D-153 step 7: whether the business lets support look right now (the "Open read-only view" button).
      const grant = d.summary.status === 'closed' ? null : await supportGrantOf(db(), detail[1]!);
      return ok({ ...d, supportAccess: grant }, { headers });
    }
    switch (key) {
      case 'GET /api/admin/overview': {
        const o = await overview(db(), now, { money });
        const attention: AttentionItem[] = [...o.attention];
        if (money) {
          const w = (await incomeReport(db(), now)).vatWatch;
          const reg = (await getSettings(db())).vatRegistered;
          if (w.warn && !reg)
            attention.push({
              kind: 'vat_watch',
              tenantId: null,
              signupId: null,
              title: `Income is at ${w.percent}% of the VAT registration threshold`,
              detail: `Last 12 months ${w.collected12m} of ${w.threshold} ETB: ask the accountant`,
              urgency: -500,
              action: 'open',
            });
        }
        for (const f of evaluate(await systemFacts()))
          if (f.level === 'warn')
            attention.push({
              kind: 'system',
              tenantId: null,
              signupId: null,
              title: f.text,
              detail: 'System check',
              urgency: -1000,
              action: 'system',
            });
        attention.sort((x, y) => x.urgency - y.urgency);
        return ok({ ...o, attention }, { headers });
      }
      case 'GET /api/admin/businesses': {
        const p = listQuery.safeParse(q);
        if (!p.success) throw badQuery();
        return ok(
          await businessList(
            db(),
            now,
            { ...p.data, endsSoon: p.data.endsSoon !== undefined, idle14: p.data.idle14 !== undefined },
            { money },
          ),
          { headers },
        );
      }
      case 'GET /api/admin/signups':
        return ok(await signupLists(db(), now), { headers });
      case 'GET /api/admin/system': {
        const facts = await systemFacts();
        return ok(
          {
            facts,
            findings: evaluate(facts),
            uptimeSec: Math.round(process.uptime()),
            node: process.version,
            checkedAt: now.toISOString(),
          },
          { headers },
        );
      }
      default: {
        requireRole(a, 'owner');
        const p = auditQuery.safeParse(q);
        if (!p.success) throw badQuery();
        return ok(await auditLog(db(), p.data), { headers });
      }
    }
  }

  const systemFacts = () =>
    gatherFacts(db(), { dbLimitMb: config.ops.dbLimitMb, backupDir: process.env.BACKUP_DIR ?? null });

  return async function admin(request, ip) {
    if (!config.platformAdmin) return json(404, errorBody(NOT_FOUND)); // console off
    const key = `${request.method} ${new URL(request.url).pathname}`;
    const limit = LIMITS[key];
    if (limit) {
      const hit = limiter.hit(`${key} ${ip ?? 'unknown'}`, limit.max, limit.windowMs);
      if (!hit.ok)
        return json(
          429,
          { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Wait a moment and try again.' } },
          new Headers({ 'retry-after': String(hit.retryAfterSec) }),
        );
    }
    try {
      const out = await route(request, ip);
      const headers = new Headers(out.headers);
      for (const c of out.cookies ?? []) headers.append('set-cookie', c);
      if (out.body === undefined)
        return new Response(null, { status: out.status, headers: applySecurityHeaders(headers) });
      return json(out.status, out.body, headers);
    } catch (e) {
      if (e instanceof HttpError) {
        return json(e.status, errorBody(e));
      }
      log?.error({ err: e }, 'unhandled error (admin)');
      return json(500, { error: { code: 'INTERNAL', message: 'Something went wrong' } });
    }
  };
}
