// Platform admin console, step 1 (D-153): staff accounts, setup link, password + authenticator code, sessions,
// lockout, roles, token separation from the business side, console audit log. Real Postgres, real handle().
import { sql, withTenant } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { createAccount } from '../src/platform/admin/accounts';
import { createAdminHandler } from '../src/platform/admin/handler';
import { base32Decode, totpAt } from '../src/platform/admin/totp';
import { call, newTenant, startTestApp, uniq, type TestEnv } from './helpers';

let env: TestEnv;
let app: Handler;
let nowMs = Date.now();
const PW = 'staff password 12345';
const OPS = 'ops@ezitrd.test';

beforeAll(async () => {
  env = await startTestApp();
  const admin = createAdminHandler({
    config: env.config,
    mailer: env.mailer,
    passwords: env.deps.passwords,
    platform: env.platform,
    clock: () => nowMs,
  });
  app = createHandler(env.deps, { admin });
});
afterAll(async () => env?.close());

const A = (c: Parameters<typeof call>[1]) => call(app, c);
/** A code that is valid "now" and newer than any earlier one (each call moves the test clock one step on). */
const code = (key: Buffer) => totpAt(key, (nowMs += 30_000) / 1000);
const COOKIE = 'ezitrd_admin_rt'; // not secure in tests

interface Staff {
  id: string;
  email: string;
  key: Buffer;
  recovery: string[];
}

async function newStaff(role: 'owner' | 'support' = 'owner'): Promise<Staff> {
  const email = `${uniq('staff')}@ezitrd.test`;
  const made = await createAccount(env.platform, env.config, { email, fullName: 'Staff Member', role });
  const start = await A({
    method: 'POST',
    url: '/api/admin/auth/setup/start',
    body: { token: made.setupToken },
  });
  expect(start.statusCode).toBe(200);
  const key = base32Decode(start.json().secret);
  const fin = await A({
    method: 'POST',
    url: '/api/admin/auth/setup/finish',
    body: { token: made.setupToken, password: PW, code: code(key) },
  });
  expect(fin.statusCode).toBe(200);
  return { id: made.adminId, email, key, recovery: fin.json().recoveryCodes };
}

const login = (email: string, password: string, ip?: string) =>
  A({ method: 'POST', url: '/api/admin/auth/login', body: { email, password }, ip });
const verify = (challenge: string, c: string, ip?: string) =>
  A({ method: 'POST', url: '/api/admin/auth/verify', body: { challenge, code: c }, ip });

async function signIn(s: Staff, ip?: string) {
  const step1 = await login(s.email, PW, ip);
  expect(step1.statusCode).toBe(200);
  const step2 = await verify(step1.json().challenge, code(s.key), ip);
  expect(step2.statusCode).toBe(200);
  const j = step2.json();
  const c = step2.cookies.find((x) => x.name === COOKIE)!;
  return { token: j.accessToken as string, cookie: `${COOKIE}=${c.value}`, setCookie: c, body: j };
}

const auditFor = (email: string) =>
  env.platform
    .selectFrom('platform_audit')
    .select(['action', 'admin_id', 'ip'])
    .where('admin_email', '=', email)
    .orderBy('created_at')
    .execute();

describe('setup link', () => {
  it('shows the authenticator secret, then sets password + 2-step and returns 10 recovery codes once', async () => {
    const email = `${uniq('setup')}@ezitrd.test`;
    const made = await createAccount(env.platform, env.config, {
      email,
      fullName: 'New Person',
      role: 'support',
    });
    expect(made.setupLink).toBe(`http://ezitrd.test/admin/setup?token=${made.setupToken}`);

    const start = await A({
      method: 'POST',
      url: '/api/admin/auth/setup/start',
      body: { token: made.setupToken },
    });
    const s = start.json();
    expect(s.email).toBe(email);
    expect(s.otpauthUri).toContain('otpauth://totp/');
    expect(s.otpauthUri).toContain(s.secret);
    // the same secret again when the page is reloaded
    const again = await A({
      method: 'POST',
      url: '/api/admin/auth/setup/start',
      body: { token: made.setupToken },
    });
    expect(again.json().secret).toBe(s.secret);
    // the secret is stored encrypted, not as text
    const row = await env.platform
      .selectFrom('platform_admin')
      .select('totp_secret')
      .where('id', '=', made.adminId)
      .executeTakeFirstOrThrow();
    expect(row.totp_secret).toMatch(/^v1\./);
    expect(row.totp_secret).not.toContain(s.secret);

    const key = base32Decode(s.secret);
    const finish = (password: string, c: string) =>
      A({
        method: 'POST',
        url: '/api/admin/auth/setup/finish',
        body: { token: made.setupToken, password, code: c },
      });
    expect((await finish('short', code(key))).statusCode).toBe(422);
    const wrong = await finish(PW, '000000');
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error.code).toBe('INVALID_CODE');

    const fin = await finish(PW, code(key));
    expect(fin.statusCode).toBe(200);
    const codes: string[] = fin.json().recoveryCodes;
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    const stored = await env.platform
      .selectFrom('platform_recovery_code')
      .select('code_hash')
      .where('admin_id', '=', made.adminId)
      .execute();
    expect(stored).toHaveLength(10);
    expect(JSON.stringify(stored)).not.toContain(codes[0]!);

    // the link works once
    expect(
      (await A({ method: 'POST', url: '/api/admin/auth/setup/start', body: { token: made.setupToken } }))
        .statusCode,
    ).toBe(410);
    expect((await finish(PW, code(key))).statusCode).toBe(410);
  });

  it('refuses an expired or unknown link', async () => {
    const made = await createAccount(env.platform, env.config, {
      email: `${uniq('exp')}@ezitrd.test`,
      fullName: 'X',
      role: 'support',
    });
    await sql`UPDATE platform_admin SET setup_expires_at = now() - interval '1 minute' WHERE id = ${made.adminId}`.execute(
      env.platform,
    );
    expect(
      (await A({ method: 'POST', url: '/api/admin/auth/setup/start', body: { token: made.setupToken } }))
        .statusCode,
    ).toBe(410);
    expect(
      (await A({ method: 'POST', url: '/api/admin/auth/setup/start', body: { token: 'x'.repeat(43) } }))
        .statusCode,
    ).toBe(410);
  });

  it('a person who has finished setup cannot get a new link by creating the account again', async () => {
    const s = await newStaff('support');
    await expect(
      createAccount(env.platform, env.config, { email: s.email, fullName: 'Again', role: 'owner' }),
    ).rejects.toThrow(/already set up/);
  });

  it('an account not yet set up can be given a fresh link (the old one stops working)', async () => {
    const email = `${uniq('re')}@ezitrd.test`;
    const first = await createAccount(env.platform, env.config, { email, fullName: 'R', role: 'support' });
    const second = await createAccount(env.platform, env.config, { email, fullName: 'R', role: 'support' });
    expect(second.adminId).toBe(first.adminId);
    expect(
      (await A({ method: 'POST', url: '/api/admin/auth/setup/start', body: { token: first.setupToken } }))
        .statusCode,
    ).toBe(410);
    expect(
      (await A({ method: 'POST', url: '/api/admin/auth/setup/start', body: { token: second.setupToken } }))
        .statusCode,
    ).toBe(200);
  });
});

describe('sign-in: password, then authenticator code', () => {
  it('signs in, sets a strict httpOnly refresh cookie limited to the console auth path, and audits it', async () => {
    const s = await newStaff();
    const si = await signIn(s);
    expect(si.body.admin).toMatchObject({
      id: s.id,
      email: s.email,
      fullName: 'Staff Member',
      role: 'owner',
    });
    expect(si.body.idleRemainingSec).toBe(15 * 60);
    expect(si.setCookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api/admin/auth' });
    expect(si.setCookie.maxAge).toBeUndefined(); // browser-session cookie
    const me = await A({ url: '/api/admin/me', token: si.token });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email: s.email, role: 'owner' });
    expect(String(me.headers['x-robots-tag'])).toContain('noindex');
    expect(me.headers['cache-control']).toBe('no-store');
    const actions = (await auditFor(s.email)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['setup_done', 'login_password_ok', 'login_ok']));
  });

  it('a wrong password and an unknown email look the same, and both are audited', async () => {
    const s = await newStaff();
    const wrong = await login(s.email, 'not the password');
    const unknown = await login('nobody@ezitrd.test', 'not the password');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect((await auditFor(s.email)).map((a) => a.action)).toContain('login_failed');
    expect((await auditFor('nobody@ezitrd.test')).map((a) => a.action)).toContain('login_failed');
  });

  it('the right password alone gives no session: only a challenge, which is not an access token', async () => {
    const s = await newStaff();
    const step1 = await login(s.email, PW);
    const j = step1.json();
    expect(j.accessToken).toBeUndefined();
    expect(step1.cookies.find((c) => c.name === COOKIE)).toBeUndefined();
    expect((await A({ url: '/api/admin/me', token: j.challenge })).statusCode).toBe(401);
  });

  it('a wrong code is refused; a code works only once; a recovery code works only once', async () => {
    const s = await newStaff();
    const ch = (await login(s.email, PW)).json().challenge;
    const bad = await verify(ch, '123456');
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('INVALID_CODE');

    const good = code(s.key);
    expect((await verify(ch, good)).statusCode).toBe(200);
    // the same code again, with a new challenge
    const ch2 = (await login(s.email, PW)).json().challenge;
    expect((await verify(ch2, good)).statusCode).toBe(401);

    const rc = s.recovery[0]!;
    const ch3 = (await login(s.email, PW)).json().challenge;
    expect((await verify(ch3, rc)).statusCode).toBe(200);
    const ch4 = (await login(s.email, PW)).json().challenge;
    expect((await verify(ch4, rc)).statusCode).toBe(401);
    expect((await auditFor(s.email)).some((a) => a.action === 'login_ok')).toBe(true);
  });

  it('no authenticator set up = no sign-in, even with a right password', async () => {
    const email = `${uniq('no2')}@ezitrd.test`;
    const made = await createAccount(env.platform, env.config, { email, fullName: 'No Two', role: 'owner' });
    const hash = await env.deps.passwords.hash(PW);
    await env.platform
      .updateTable('platform_admin')
      .set({ password_hash: hash })
      .where('id', '=', made.adminId)
      .execute();
    const r = await login(email, PW);
    expect(r.statusCode).toBe(401);
    expect(r.json().challenge).toBeUndefined();
  });

  it('a deactivated person cannot sign in and an open session stops working', async () => {
    const s = await newStaff();
    const si = await signIn(s);
    await env.platform
      .updateTable('platform_admin')
      .set({ is_active: false })
      .where('id', '=', s.id)
      .execute();
    expect((await A({ url: '/api/admin/me', token: si.token })).statusCode).toBe(401);
    expect((await login(s.email, PW)).statusCode).toBe(401);
    expect((await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: si.cookie })).statusCode).toBe(
      401,
    );
  });
});

describe('lockout and rate limit', () => {
  it('locks the account after 5 wrong passwords, says so, and emails the alert address', async () => {
    const s = await newStaff();
    // four wrong answers are plain refusals; the fifth is the one that locks, and says so
    for (let i = 0; i < 4; i++) expect((await login(s.email, `wrong ${i}`)).statusCode).toBe(401);
    expect((await login(s.email, 'wrong 4')).statusCode).toBe(429);
    const locked = await login(s.email, PW);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.code).toBe('LOCKED');
    expect(env.mailer.sent.find((m) => m.to === OPS && m.text.includes(s.email))).toBeTruthy();
    expect((await auditFor(s.email)).map((a) => a.action)).toContain('locked');
    // after the lock ends the right password works again
    await env.platform
      .updateTable('platform_admin')
      .set({ locked_until: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', s.id)
      .execute();
    await signIn(s);
  });

  it('wrong codes count towards the lockout too', async () => {
    const s = await newStaff();
    for (let i = 0; i < 5; i++) {
      const ch = (await login(s.email, PW)).json().challenge;
      expect((await verify(ch, '111111')).statusCode).toBe(i < 4 ? 401 : 429);
    }
    const row = await env.platform
      .selectFrom('platform_admin')
      .select('locked_until')
      .where('id', '=', s.id)
      .executeTakeFirstOrThrow();
    expect(row.locked_until).not.toBeNull();
  });

  it('limits sign-in attempts per IP', async () => {
    const ip = '10.99.0.7';
    let last = 0;
    let retry: unknown;
    for (let i = 0; i < 11; i++) {
      const r = await login('nobody@ezitrd.test', 'x', ip);
      last = r.statusCode;
      retry = r.headers['retry-after'];
    }
    expect(last).toBe(429);
    expect(Number(retry)).toBeGreaterThan(0);
  });
});

describe('sessions', () => {
  it('rotates the refresh token; using an old one ends the whole session', async () => {
    const s = await newStaff();
    const si = await signIn(s);
    const r1 = await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: si.cookie });
    expect(r1.statusCode).toBe(200);
    const cookie2 = `${COOKIE}=${r1.cookies.find((c) => c.name === COOKIE)!.value}`;
    expect(cookie2).not.toBe(si.cookie);
    expect((await A({ url: '/api/admin/me', token: r1.json().accessToken })).statusCode).toBe(200);
    // the first token again = theft signal: refused, and the newer one dies with it
    expect((await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: si.cookie })).statusCode).toBe(
      401,
    );
    expect((await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: cookie2 })).statusCode).toBe(
      401,
    );
    expect((await A({ url: '/api/admin/me', token: r1.json().accessToken })).statusCode).toBe(401);
  });

  it('signs out after 15 minutes without activity (401 SESSION_IDLE) and refresh is refused', async () => {
    const s = await newStaff();
    const si = await signIn(s);
    await sql`UPDATE platform_session SET last_activity_at = now() - interval '16 minutes' WHERE admin_id = ${s.id}`.execute(
      env.platform,
    );
    const r = await A({ url: '/api/admin/me', token: si.token });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('SESSION_IDLE');
    expect((await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: si.cookie })).statusCode).toBe(
      401,
    );
  });

  it('a refresh is not activity, the heartbeat is', async () => {
    const s = await newStaff();
    const si = await signIn(s);
    await sql`UPDATE platform_session SET last_activity_at = now() - interval '10 minutes' WHERE admin_id = ${s.id}`.execute(
      env.platform,
    );
    const rf = await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: si.cookie });
    expect(rf.statusCode).toBe(200);
    expect(rf.json().idleRemainingSec).toBeLessThanOrEqual(5 * 60);
    expect(rf.json().idleRemainingSec).toBeGreaterThan(4 * 60);
    const hb = await A({ method: 'POST', url: '/api/admin/auth/activity', token: rf.json().accessToken });
    expect(hb.statusCode).toBe(204);
    const me = await A({ url: '/api/admin/me', token: rf.json().accessToken });
    expect(Number(me.headers['x-session-idle-remaining'])).toBeGreaterThan(14 * 60);
  });

  it('ends after 8 hours whatever the activity', async () => {
    const s = await newStaff();
    const si = await signIn(s);
    await sql`UPDATE platform_session SET expires_at = now() - interval '1 second' WHERE admin_id = ${s.id}`.execute(
      env.platform,
    );
    expect((await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: si.cookie })).statusCode).toBe(
      401,
    );
    expect((await A({ url: '/api/admin/me', token: si.token })).statusCode).toBe(401);
  });

  it('sign-out ends the session and clears the cookie; the token stops working at once', async () => {
    const s = await newStaff();
    const si = await signIn(s);
    const out = await A({ method: 'POST', url: '/api/admin/auth/logout', cookie: si.cookie });
    expect(out.statusCode).toBe(204);
    expect(out.cookies.find((c) => c.name === COOKIE)?.value).toBe('');
    expect((await A({ url: '/api/admin/me', token: si.token })).statusCode).toBe(401);
    expect((await auditFor(s.email)).map((a) => a.action)).toContain('logout');
  });
});

describe('the console and the businesses never share tokens', () => {
  it('a business token is refused by the console; a console token is refused by business routes', async () => {
    const t = await newTenant(env);
    const s = await newStaff();
    const si = await signIn(s);
    for (const url of ['/api/admin/me', '/api/admin/staff']) {
      expect((await A({ url, token: t.admin.token })).statusCode).toBe(401);
    }
    expect(
      (await A({ method: 'POST', url: '/api/admin/auth/activity', token: t.admin.token })).statusCode,
    ).toBe(401);
    expect((await A({ url: '/api/me', host: t.host, token: si.token })).statusCode).toBe(401);
    expect((await A({ url: '/api/users', host: t.host, token: si.token })).statusCode).toBe(401);
    // a business refresh cookie is not a console one and the other way round
    expect(
      (await A({ method: 'POST', url: '/api/admin/auth/refresh', cookie: t.admin.cookie })).statusCode,
    ).toBe(401);
    expect(
      (await A({ method: 'POST', url: '/api/auth/refresh', host: t.host, cookie: si.cookie })).statusCode,
    ).toBe(401);
  });

  it('is switched off (404) when the console secrets are not set', async () => {
    const off = createHandler(env.deps, {
      admin: createAdminHandler({
        config: { ...env.config, platformAdmin: null },
        mailer: env.mailer,
        passwords: env.deps.passwords,
        platform: env.platform,
      }),
    });
    const body = { email: 'a@b.co', password: 'x' };
    expect((await call(off, { method: 'POST', url: '/api/admin/auth/login', body })).statusCode).toBe(404);
    expect((await call(env.app, { url: '/api/admin/me' })).statusCode).toBe(404); // no admin handler at all
  });

  it('the app role (the business request path) cannot touch any console table', async () => {
    const t = await newTenant(env);
    for (const table of ['platform_admin', 'platform_session', 'platform_recovery_code', 'platform_audit']) {
      await expect(
        withTenant(env.db, t.id, (trx) => sql.raw(`SELECT 1 FROM ${table} LIMIT 1`).execute(trx)),
      ).rejects.toThrow(/permission denied/);
    }
  });
});

describe('roles', () => {
  it('support is refused on owner routes; owner may list the staff (and no secrets are in the list)', async () => {
    const owner = await newStaff('owner');
    const support = await newStaff('support');
    const so = await signIn(owner);
    const ss = await signIn(support);
    expect((await A({ url: '/api/admin/staff', token: ss.token })).statusCode).toBe(403);
    const list = await A({ url: '/api/admin/staff', token: so.token });
    expect(list.statusCode).toBe(200);
    const rows = list.json().staff as { email: string; role: string }[];
    expect(rows.find((r) => r.email === owner.email)?.role).toBe('owner');
    expect(rows.find((r) => r.email === support.email)?.role).toBe('support');
    expect(list.body).not.toMatch(/password|totp_secret|v1\./i);
    expect((await A({ url: '/api/admin/staff' })).statusCode).toBe(401);
  });
});

describe('the console audit log is append-only', () => {
  it('the platform role can add rows but not change or delete them', async () => {
    const s = await newStaff();
    await signIn(s);
    await expect(
      env.platform
        .updateTable('platform_audit')
        .set({ action: 'x' })
        .where('admin_email', '=', s.email)
        .execute(),
    ).rejects.toThrow(/permission denied/);
    await expect(
      env.platform.deleteFrom('platform_audit').where('admin_email', '=', s.email).execute(),
    ).rejects.toThrow(/permission denied/);
  });

  it('keeps the client IP of a sign-in', async () => {
    const s = await newStaff();
    await signIn(s, '10.7.7.7');
    expect(
      (await auditFor(s.email)).some((a) => a.action === 'login_ok' && String(a.ip) === '10.7.7.7'),
    ).toBe(true);
  });
});
