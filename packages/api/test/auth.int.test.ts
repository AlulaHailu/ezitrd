import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '../src/auth/crypto';
import { lockMinutes } from '../src/routes/auth';
import {
  addUser,
  call,
  login,
  newTenant,
  PASSWORD,
  refreshCookie,
  tokenFromMail,
  startTestApp,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let t1: TestTenant;
let t2: TestTenant;

beforeAll(async () => {
  env = await startTestApp();
  // Same admin email in both tenants (roadmap acceptance: "two users with the same email in different tenants work").
  t1 = await newTenant(env, { adminEmail: 'same@example.com' });
  t2 = await newTenant(env, { adminEmail: 'same@example.com' });
});
afterAll(async () => env?.close());

const loginAs = (host: string, email: string, password: string, ip?: string) =>
  call(env.app, {
    method: 'POST',
    url: '/api/auth/login',
    host,
    body: { email, password },
    ...(ip ? { ip } : {}),
  });

describe('login', () => {
  it('the same email signs in separately on each tenant host', async () => {
    const r1 = await loginAs(t1.host, 'same@example.com', PASSWORD);
    const r2 = await loginAs(t2.host, 'same@example.com', PASSWORD);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r1.json().user.id).not.toBe(r2.json().user.id);
    const me = await call(env.app, { url: '/api/me', host: t1.host, token: r1.json().accessToken });
    expect(me.json().tenant.subdomain).toBe(t1.subdomain);
  });

  it('wrong password and unknown email get the identical generic answer', async () => {
    const bad = await loginAs(t1.host, 'same@example.com', 'wrong-password');
    const unknown = await loginAs(t1.host, 'nobody@example.com', 'wrong-password');
    expect(bad.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(bad.body).toBe(unknown.body);
  });

  it('records failed logins in the audit log without the password', async () => {
    await loginAs(t1.host, 'nobody2@example.com', 'secret-attempt-123');
    const rows = await sql<{ after_data: Record<string, unknown> }>`
      SELECT after_data FROM audit_log WHERE tenant_id = ${t1.id} AND action = 'auth.login_fail'
      AND after_data->>'email' = 'nobody2@example.com'`.execute(env.platform);
    expect(rows.rows).toHaveLength(1);
    expect(JSON.stringify(rows.rows[0])).not.toContain('secret-attempt-123');
  });

  it('locks the account after 5 failures, then refuses even the right password', async () => {
    const u = await addUser(env, t1, 'sales');
    for (let i = 0; i < 5; i++)
      expect((await loginAs(t1.host, u.email, 'nope-nope-nope')).statusCode).toBe(401);
    const right = await loginAs(t1.host, u.email, PASSWORD);
    expect(right.statusCode).toBe(401);
    const row = await env.platform
      .selectFrom('app_user')
      .select(['failed_attempts', 'locked_until'])
      .where('id', '=', u.userId)
      .executeTakeFirstOrThrow();
    expect(row.failed_attempts).toBe(5);
    expect(row.locked_until!.getTime()).toBeGreaterThan(Date.now());
  });

  it('lockout grows exponentially and is capped at 60 minutes', () => {
    expect([4, 5, 6, 7, 10, 20].map(lockMinutes)).toEqual([0, 1, 2, 4, 32, 60]);
  });

  it('rate-limits login per IP', async () => {
    const ip = '10.99.99.99';
    const codes = [];
    for (let i = 0; i < 11; i++)
      codes.push((await loginAs(t1.host, 'nobody@example.com', 'x', ip)).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('refresh allows 300 per minute per IP (an office shares one IP), then 429 (D-122)', async () => {
    const ip = '10.99.99.98';
    const codes: number[] = [];
    for (let i = 0; i < 301; i++)
      codes.push((await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, ip })).statusCode);
    expect(codes.slice(0, 300).every((c) => c === 401)).toBe(true); // no cookie: refused, but not throttled
    expect(codes[300]).toBe(429);
  });

  it('an invited user cannot sign in before accepting the invite', async () => {
    const roles = (await call(env.app, { url: '/api/roles', host: t1.host, token: t1.admin.token })).json()
      .roles;
    const viewer = roles.find((r: { code: string }) => r.code === 'viewer');
    await call(env.app, {
      method: 'POST',
      url: '/api/users',
      host: t1.host,
      token: t1.admin.token,
      body: { email: 'pending@example.com', fullName: 'Pending', roleId: viewer.id },
    });
    expect((await loginAs(t1.host, 'pending@example.com', '!invite-pending')).statusCode).toBe(401);
  });
});

describe('refresh tokens', () => {
  it('rotate on every use; reusing an old one revokes the whole family', async () => {
    const s = await login(env, t1.host, 'same@example.com');
    const r1 = await call(env.app, {
      method: 'POST',
      url: '/api/auth/refresh',
      host: t1.host,
      cookie: s.cookie,
    });
    expect(r1.statusCode).toBe(200);
    const c2 = refreshCookie(r1)!;
    expect(c2).not.toBe(s.cookie);

    // Attacker replays the first (already rotated) token after the grace window (D-131).
    await sql`UPDATE user_session SET revoked_at = revoked_at - interval '31 seconds'
              WHERE refresh_hash = ${sha256(s.cookie.split('=')[1]!)}`.execute(env.platform);
    const replay = await call(env.app, {
      method: 'POST',
      url: '/api/auth/refresh',
      host: t1.host,
      cookie: s.cookie,
    });
    expect(replay.statusCode).toBe(401);
    // The legitimate newest token is now dead too.
    const after = await call(env.app, {
      method: 'POST',
      url: '/api/auth/refresh',
      host: t1.host,
      cookie: c2,
    });
    expect(after.statusCode).toBe(401);
  });

  it('two tabs refreshing with the same cookie at once both stay signed in (D-131)', async () => {
    const s = await login(env, t1.host, 'same@example.com');
    const send = () => call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: s.cookie });
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    // Exactly one of them rotated the cookie; the other only got an access token.
    const cookies = [refreshCookie(a), refreshCookie(b)].filter(Boolean);
    expect(cookies).toHaveLength(1);
    expect(JSON.parse(a.body).accessToken).toBeTruthy();
    expect(JSON.parse(b.body).accessToken).toBeTruthy();
    // The rotated cookie still works: nothing was revoked.
    const next = await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: cookies[0] });
    expect(next.statusCode).toBe(200);
  });

  it('a rotated cookie within the grace window gives an access token but no new cookie (D-131)', async () => {
    const s = await login(env, t1.host, 'same@example.com');
    const r1 = await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: s.cookie });
    const c2 = refreshCookie(r1)!;
    const late = await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: s.cookie });
    expect(late.statusCode).toBe(200);
    expect(refreshCookie(late)).toBeUndefined();
    expect(late.cookies.find((x) => x.name === 'ezitrd_rt')).toBeUndefined(); // not cleared either
    expect((await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: c2 })).statusCode).toBe(200);
  });

  it('a rotated cookie gets no grace after sign-out (D-131)', async () => {
    const s = await login(env, t1.host, 'same@example.com');
    const r1 = await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: s.cookie });
    const c2 = refreshCookie(r1)!;
    const out = await call(env.app, { method: 'POST', url: '/api/auth/logout', host: t1.host, cookie: c2 });
    expect(out.statusCode).toBeLessThan(300);
    const old = await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: s.cookie });
    expect(old.statusCode).toBe(401);
  });

  it('a refresh cookie from tenant 1 does nothing on tenant 2', async () => {
    const s = await login(env, t1.host, 'same@example.com');
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/auth/refresh',
      host: t2.host,
      cookie: s.cookie,
    });
    expect(r.statusCode).toBe(401);
  });

  it('the cookie is httpOnly, SameSite=Lax, scoped to /api/auth, and host-only (no Domain)', async () => {
    const res = await loginAs(t1.host, 'same@example.com', PASSWORD);
    const c = res.cookies.find((x) => x.name === 'ezitrd_rt')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Lax');
    expect(c.path).toBe('/api/auth');
    expect(c.domain).toBeUndefined();
  });

  it('logout revokes the session', async () => {
    const s = await login(env, t1.host, 'same@example.com');
    expect(
      (await call(env.app, { method: 'POST', url: '/api/auth/logout', host: t1.host, cookie: s.cookie }))
        .statusCode,
    ).toBe(200);
    expect(
      (await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: s.cookie }))
        .statusCode,
    ).toBe(401);
  });
});

describe('password reset', () => {
  it('answers the same for unknown emails and sends nothing', async () => {
    const before = env.mailer.sent.length;
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      host: t1.host,
      body: { email: 'ghost@example.com' },
    });
    const known = await call(env.app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      host: t2.host,
      body: { email: 'same@example.com' },
    });
    expect(r.statusCode).toBe(202);
    expect(known.statusCode).toBe(202);
    expect(r.body).toBe(known.body);
    expect(env.mailer.sent.length).toBe(before + 1); // only the known one
  });

  it('reset works once, signs out old sessions and old access tokens', async () => {
    const u = await addUser(env, t1, 'viewer');
    await call(env.app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      host: t1.host,
      body: { email: u.email },
    });
    const token = tokenFromMail(env.mailer, u.email);
    const reset = await call(env.app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      host: t1.host,
      body: { token, password: 'brand new password' },
    });
    expect(reset.statusCode).toBe(200);

    expect((await call(env.app, { url: '/api/me', host: t1.host, token: u.token })).statusCode).toBe(401); // token_version bumped
    expect(
      (await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t1.host, cookie: u.cookie }))
        .statusCode,
    ).toBe(401);
    expect((await loginAs(t1.host, u.email, 'brand new password')).statusCode).toBe(200);

    const again = await call(env.app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      host: t1.host,
      body: { token, password: 'another password!' },
    });
    expect(again.statusCode).toBe(400);
  });

  it('an expired reset token is rejected', async () => {
    const u = await addUser(env, t1, 'viewer');
    await call(env.app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      host: t1.host,
      body: { email: u.email },
    });
    const token = tokenFromMail(env.mailer, u.email);
    await sql`UPDATE auth_token SET expires_at = now() - interval '1 minute' WHERE tenant_id = ${t1.id} AND user_id = ${u.userId}`.execute(
      env.platform,
    );
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      host: t1.host,
      body: { token, password: 'brand new password' },
    });
    expect(r.statusCode).toBe(400);
  });

  it('a reset token from tenant 1 does not work on tenant 2', async () => {
    await call(env.app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      host: t1.host,
      body: { email: 'same@example.com' },
    });
    const token = tokenFromMail(env.mailer, 'same@example.com');
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      host: t2.host,
      body: { token, password: 'brand new password' },
    });
    expect(r.statusCode).toBe(400);
  });

  it('change-password requires the current password and rotates tokens', async () => {
    const u = await addUser(env, t1, 'sales');
    const wrong = await call(env.app, {
      method: 'POST',
      url: '/api/auth/change-password',
      host: t1.host,
      token: u.token,
      body: { currentPassword: 'nope', newPassword: 'a new password!!' },
    });
    expect(wrong.statusCode).toBe(400);
    const ok = await call(env.app, {
      method: 'POST',
      url: '/api/auth/change-password',
      host: t1.host,
      token: u.token,
      body: { currentPassword: PASSWORD, newPassword: 'a new password!!' },
    });
    expect(ok.statusCode).toBe(200);
    expect((await call(env.app, { url: '/api/me', host: t1.host, token: u.token })).statusCode).toBe(401);
    expect(
      (await call(env.app, { url: '/api/me', host: t1.host, token: ok.json().accessToken })).statusCode,
    ).toBe(200);
  });
});

describe('access tokens', () => {
  it('rejects missing, garbage and tampered tokens', async () => {
    expect((await call(env.app, { url: '/api/me', host: t1.host })).statusCode).toBe(401);
    expect((await call(env.app, { url: '/api/me', host: t1.host, token: 'garbage' })).statusCode).toBe(401);
    const [h, p, s] = t1.admin.token.split('.');
    const payload = JSON.parse(Buffer.from(p!, 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...payload, tid: t2.id })).toString('base64url');
    expect(
      (await call(env.app, { url: '/api/me', host: t2.host, token: `${h}.${forged}.${s}` })).statusCode,
    ).toBe(401);
  });

  it('rejects alg=none tokens', async () => {
    const [, p] = t1.admin.token.split('.');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${p}.`;
    expect((await call(env.app, { url: '/api/me', host: t1.host, token: none })).statusCode).toBe(401);
  });
});
