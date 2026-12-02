// D-83 idle timeout: 15 minutes without user activity ends the session ON THE SERVER.
// "Time passes" by moving user_session.last_activity_at back in the database (no real waiting).
// Activity = any signed-in API request, or POST /api/auth/activity (the web app's heartbeat after real input).
// /api/auth/refresh alone is NOT activity, so an unattended tab cannot keep itself signed in.
import { sql } from '@ezitrd/db';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256, signAccessToken } from '../src/auth/crypto';
import {
  call,
  login,
  newTenant,
  refreshCookie,
  startTestApp,
  type Session,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let t1: TestTenant;
let t2: TestTenant;

beforeAll(async () => {
  env = await startTestApp();
  t1 = await newTenant(env);
  t2 = await newTenant(env);
});
afterAll(async () => env?.close());

const cookieValue = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);

/** The session (refresh family) behind a refresh cookie. */
async function familyOf(cookie: string): Promise<string> {
  const { rows } = await sql<{ family_id: string }>`
    SELECT family_id FROM user_session WHERE refresh_hash = ${sha256(cookieValue(cookie))}`.execute(
    env.platform,
  );
  return rows[0]!.family_id;
}

/** Pretend `minutes` have passed since the session's last recorded activity. */
async function ageSession(family: string, minutes: number): Promise<void> {
  await sql`UPDATE user_session SET last_activity_at = last_activity_at - make_interval(secs => ${minutes * 60})
            WHERE family_id = ${family} AND revoked_at IS NULL`.execute(env.platform);
}

/** Seconds since the live row of the session last recorded activity (null if no live row). */
async function idleSeconds(family: string): Promise<number | null> {
  const { rows } = await sql<{ s: string }>`
    SELECT extract(epoch FROM now() - last_activity_at) AS s FROM user_session
    WHERE family_id = ${family} AND revoked_at IS NULL`.execute(env.platform);
  return rows[0] ? Number(rows[0].s) : null;
}

const me = (host: string, token: string) => call(env.app, { url: '/api/me', host, token });
const refresh = (host: string, cookie: string) =>
  call(env.app, { method: 'POST', url: '/api/auth/refresh', host, cookie });
const heartbeat = (host: string, token: string) =>
  call(env.app, { method: 'POST', url: '/api/auth/activity', host, token });

async function freshLogin(t: TestTenant = t1): Promise<Session & { family: string }> {
  const s = await login(env, t.host, 'owner@example.com');
  return { ...s, family: await familyOf(s.cookie) };
}

describe('session id in the access token', () => {
  it('the access token carries the session id (refresh family)', async () => {
    const s = await freshLogin();
    expect(decodeJwt(s.token).sid).toBe(s.family);
  });

  it('a token without a session id is refused', async () => {
    const s = await freshLogin();
    const { sub, tid, rid, ver } = decodeJwt(s.token) as Record<string, unknown>;
    // Signed with the real secret but no sid (like tokens issued before the idle timeout existed).
    const { SignJWT } = await import('jose');
    const noSid = await new SignJWT({ tid, rid, ver })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(sub as string)
      .setIssuer('ezitrd')
      .setAudience('ezitrd-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(env.config.jwtSecret);
    expect((await me(t1.host, noSid)).statusCode).toBe(401);
  });

  it('logout ends the access token immediately, not only the refresh cookie', async () => {
    const s = await freshLogin();
    expect((await me(t1.host, s.token)).statusCode).toBe(200);
    await call(env.app, { method: 'POST', url: '/api/auth/logout', host: t1.host, cookie: s.cookie });
    expect((await me(t1.host, s.token)).statusCode).toBe(401);
  });

  it('the access token from before a refresh keeps working (same session, requests in flight)', async () => {
    const s = await freshLogin();
    expect((await refresh(t1.host, s.cookie)).statusCode).toBe(200);
    expect((await me(t1.host, s.token)).statusCode).toBe(200);
  });
});

describe('idle timeout (15 minutes)', () => {
  it('14 minutes idle: still signed in', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 14);
    expect((await me(t1.host, s.token)).statusCode).toBe(200);
  });

  it('16 minutes idle: 401 SESSION_IDLE, session revoked on the server, refresh refused', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 16);
    const r = await me(t1.host, s.token);
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('SESSION_IDLE');
    expect(await idleSeconds(s.family)).toBeNull(); // no live row left: revoked, and it stays revoked
    expect((await refresh(t1.host, s.cookie)).statusCode).toBe(401);
    expect((await me(t1.host, s.token)).statusCode).toBe(401);
  });

  it('the idle sign-out is in the audit log', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 16);
    await me(t1.host, s.token);
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM audit_log
      WHERE tenant_id = ${t1.id} AND action = 'auth.idle_timeout' AND actor_user_id = ${s.userId}
        AND after_data->>'session' = ${s.family}`.execute(env.platform);
    expect(rows[0]!.n).toBe(1);
  });

  it('the browser logging out after an idle sign-out is not recorded as a second sign-out', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 16);
    await me(t1.host, s.token); // server ends the session
    const before = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = ${t1.id} AND action = 'auth.logout'
        AND actor_user_id = ${s.userId}`.execute(env.platform);
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/auth/logout',
      host: t1.host,
      cookie: s.cookie,
    });
    expect(r.statusCode).toBe(200);
    const after = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = ${t1.id} AND action = 'auth.logout'
        AND actor_user_id = ${s.userId}`.execute(env.platform);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });

  it('a refresh after 16 minutes idle is refused with SESSION_IDLE and revokes the session', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 16);
    const r = await refresh(t1.host, s.cookie);
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('SESSION_IDLE');
    expect(await idleSeconds(s.family)).toBeNull();
    expect((await me(t1.host, s.token)).statusCode).toBe(401);
  });

  it('refresh alone does NOT count as activity (an open tab cannot keep itself alive)', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 10);
    const r1 = await refresh(t1.host, s.cookie);
    expect(r1.statusCode).toBe(200);
    // The new refresh row inherits the old last activity: still ~10 minutes idle.
    expect(await idleSeconds(s.family)).toBeGreaterThan(9 * 60);
    expect(r1.json().idleRemainingSec).toBeLessThanOrEqual(5 * 60);
    await ageSession(s.family, 6); // 16 minutes since real activity
    const r2 = await refresh(t1.host, refreshCookie(r1)!);
    expect(r2.statusCode).toBe(401);
    expect(r2.json().error.code).toBe('SESSION_IDLE');
  });

  it('the heartbeat counts as activity and always records it', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 10);
    const hb = await heartbeat(t1.host, s.token);
    expect(hb.statusCode).toBe(204);
    expect(await idleSeconds(s.family)).toBeLessThan(5);
    await ageSession(s.family, 10); // 10 minutes after the heartbeat, 20 after login
    expect((await me(t1.host, s.token)).statusCode).toBe(200);
  });

  it('any signed-in request counts, at most one write per minute per session', async () => {
    const s = await freshLogin();
    await sql`UPDATE user_session SET last_activity_at = now() - interval '30 seconds'
              WHERE family_id = ${s.family} AND revoked_at IS NULL`.execute(env.platform);
    await me(t1.host, s.token);
    expect(await idleSeconds(s.family)).toBeGreaterThan(25); // throttled: not rewritten
    await ageSession(s.family, 1); // now ~90 s
    await me(t1.host, s.token);
    expect(await idleSeconds(s.family)).toBeLessThan(5); // written
  });

  it('signed-in responses tell the browser how long until idle sign-out', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 0.5); // 30 s: throttled, not rewritten
    const r = await me(t1.host, s.token);
    const left = Number(r.headers['x-session-idle-remaining']);
    expect(left).toBeGreaterThan(14 * 60);
    expect(left).toBeLessThanOrEqual(14 * 60 + 31);
    const hb = await heartbeat(t1.host, s.token);
    expect(Number(hb.headers['x-session-idle-remaining'])).toBe(15 * 60);
  });

  it('a heartbeat on an idle session does not revive it', async () => {
    const s = await freshLogin();
    await ageSession(s.family, 16);
    const r = await heartbeat(t1.host, s.token);
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('SESSION_IDLE');
  });

  it('the login response says the full 15 minutes are left', async () => {
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/auth/login',
      host: t1.host,
      body: { email: 'owner@example.com', password: 'correct horse battery', workspaceId: t1.id },
    });
    expect(r.json().idleRemainingSec).toBe(15 * 60);
  });
});

describe('refresh cookie is a browser-session cookie', () => {
  it('has no Max-Age or Expires, so closing the browser ends the session', async () => {
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/auth/login',
      host: t1.host,
      body: { email: 'owner@example.com', password: 'correct horse battery', workspaceId: t1.id },
    });
    const c = r.cookies.find((x) => x.name === 'ezitrd_rt')!;
    expect(c.maxAge).toBeUndefined();
    expect(c.expires).toBeUndefined();
  });
});

describe('cross-tenant', () => {
  it("tenant 1's session id is never accepted inside a token of tenant 2, even an otherwise valid one", async () => {
    const a = await freshLogin(t1);
    const b = await freshLogin(t2);
    const bClaims = decodeJwt(b.token) as { sub: string; tid: string; rid: string; ver: number };
    // Worst case: the token signature is valid and every claim is tenant 2's except the session id.
    const forged = await signAccessToken(env.config, { ...bClaims, sid: a.family });
    const r = await me(t2.host, forged);
    expect(r.statusCode).toBe(401);
    // Tenant 1's session is untouched by the attempt.
    expect(await idleSeconds(a.family)).not.toBeNull();
    expect((await me(t1.host, a.token)).statusCode).toBe(200);
  });

  it("aging tenant 1's session does not affect tenant 2's session", async () => {
    const a = await freshLogin(t1);
    const b = await freshLogin(t2);
    await ageSession(a.family, 16);
    expect((await me(t1.host, a.token)).statusCode).toBe(401);
    expect((await me(t2.host, b.token)).statusCode).toBe(200);
  });
});
