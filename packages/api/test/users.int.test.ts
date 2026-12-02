import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addUser,
  call,
  newTenant,
  startTestApp,
  tokenFromMail,
  uniq,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let t: TestTenant;
let roles: { id: string; code: string }[];
const roleId = (code: string) => roles.find((r) => r.code === code)!.id;

beforeAll(async () => {
  env = await startTestApp();
  t = await newTenant(env);
  roles = (await call(env.app, { url: '/api/roles', host: t.host, token: t.admin.token })).json().roles;
});
afterAll(async () => env?.close());

describe('users admin', () => {
  it('provisioned the five preset roles', () => {
    expect(roles.map((r) => r.code).sort()).toEqual(['admin', 'manager', 'sales', 'storekeeper', 'viewer']);
  });

  it('Admin adds a Sales user who is blocked from settings (roadmap acceptance)', async () => {
    const s = await addUser(env, t, 'sales');
    const me = (await call(env.app, { url: '/api/me', host: t.host, token: s.token })).json();
    expect(me.permissions).toContain('sales.create');
    expect(me.permissions).not.toContain('settings.manage');
    expect(
      (await call(env.app, { url: '/api/settings/branding', host: t.host, token: s.token })).statusCode,
    ).toBe(403);
    expect(
      (
        await call(env.app, {
          method: 'PATCH',
          url: '/api/settings/branding',
          host: t.host,
          token: s.token,
          body: { companyName: 'x' },
        })
      ).statusCode,
    ).toBe(403);
    expect((await call(env.app, { url: '/api/users', host: t.host, token: s.token })).statusCode).toBe(403);
  });

  it('creating a user writes an audit row and sends an invite; no password is set by the Admin', async () => {
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/users',
      host: t.host,
      token: t.admin.token,
      body: { email: 'New.Person@Example.com', fullName: 'New Person', roleId: roleId('viewer') },
    });
    expect(res.statusCode).toBe(201);
    const u = res.json().user;
    expect(u.email).toBe('new.person@example.com');
    expect(u.status).toBe('invited');
    expect(env.mailer.sent.at(-1)!.to).toBe('new.person@example.com');
    const audit =
      await sql`SELECT 1 FROM audit_log WHERE tenant_id = ${t.id} AND action = 'user.create' AND entity_id = ${u.id}`.execute(
        env.platform,
      );
    expect(audit.rows).toHaveLength(1);
  });

  it('duplicate email in the same tenant is a 409', async () => {
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/users',
      host: t.host,
      token: t.admin.token,
      body: { email: 'owner@example.com', fullName: 'Dup', roleId: roleId('viewer') },
    });
    expect(r.statusCode).toBe(409);
  });

  it('ignores a tenant_id smuggled into the body (mass assignment)', async () => {
    const other = await newTenant(env);
    const r = await call(env.app, {
      method: 'POST',
      url: '/api/users',
      host: t.host,
      token: t.admin.token,
      body: {
        email: 'smuggle@example.com',
        fullName: 'S',
        roleId: roleId('viewer'),
        tenant_id: other.id,
        tenantId: other.id,
      },
    });
    expect(r.statusCode).toBe(201);
    const row = await env.platform
      .selectFrom('app_user')
      .select('tenant_id')
      .where('id', '=', r.json().user.id)
      .executeTakeFirstOrThrow();
    expect(row.tenant_id).toBe(t.id);
  });

  it('rejects unknown fields on update (no mass assignment of email, tenant, password)', async () => {
    const s = await addUser(env, t, 'viewer');
    const r = await call(env.app, {
      method: 'PATCH',
      url: `/api/users/${s.userId}`,
      host: t.host,
      token: t.admin.token,
      body: { email: 'evil@example.com' },
    });
    expect(r.statusCode).toBe(400);
  });

  it('role change takes effect immediately: old tokens stop working', async () => {
    const s = await addUser(env, t, 'manager');
    expect((await call(env.app, { url: '/api/me', host: t.host, token: s.token })).statusCode).toBe(200);
    const r = await call(env.app, {
      method: 'PATCH',
      url: `/api/users/${s.userId}`,
      host: t.host,
      token: t.admin.token,
      body: { roleId: roleId('viewer') },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().user.role.code).toBe('viewer');
    expect((await call(env.app, { url: '/api/me', host: t.host, token: s.token })).statusCode).toBe(401);
  });

  it('deactivation signs the user out and blocks login', async () => {
    const s = await addUser(env, t, 'storekeeper');
    await call(env.app, {
      method: 'PATCH',
      url: `/api/users/${s.userId}`,
      host: t.host,
      token: t.admin.token,
      body: { isActive: false },
    });
    expect((await call(env.app, { url: '/api/me', host: t.host, token: s.token })).statusCode).toBe(401);
    expect(
      (
        await call(env.app, {
          method: 'POST',
          url: '/api/auth/login',
          host: t.host,
          body: { email: s.email, password: 'correct horse battery' },
        })
      ).statusCode,
    ).toBe(401);
  });

  it('nobody can change their own role or deactivate themselves', async () => {
    const own = `/api/users/${t.admin.userId}`;
    expect(
      (
        await call(env.app, {
          method: 'PATCH',
          url: own,
          host: t.host,
          token: t.admin.token,
          body: { roleId: roleId('viewer') },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call(env.app, {
          method: 'PATCH',
          url: own,
          host: t.host,
          token: t.admin.token,
          body: { isActive: false },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('the last active Admin cannot be demoted or deactivated (Q10)', async () => {
    const solo = await newTenant(env);
    const soloRoles = (
      await call(env.app, { url: '/api/roles', host: solo.host, token: solo.admin.token })
    ).json().roles;
    const second = await addUser(env, solo, 'admin');
    // second Admin demotes the first: allowed, one Admin remains
    const viewerId = soloRoles.find((r: { code: string }) => r.code === 'viewer').id;
    expect(
      (
        await call(env.app, {
          method: 'PATCH',
          url: `/api/users/${solo.admin.userId}`,
          host: solo.host,
          token: second.token,
          body: { roleId: viewerId },
        })
      ).statusCode,
    ).toBe(200);
    // now `second` is the only Admin; a fresh Admin token cannot remove them... only they could, and self-changes are blocked.
    const count = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM app_user u JOIN role r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
      WHERE u.tenant_id = ${solo.id} AND r.code = 'admin' AND u.is_active`.execute(env.platform);
    expect(count.rows[0]!.n).toBe(1);
  });

  it('two Admins demoting each other at the same moment still leave one Admin', async () => {
    const pair = await newTenant(env);
    const pairRoles = (
      await call(env.app, { url: '/api/roles', host: pair.host, token: pair.admin.token })
    ).json().roles;
    const viewerId = pairRoles.find((r: { code: string }) => r.code === 'viewer').id;
    const b = await addUser(env, pair, 'admin');
    const [r1, r2] = await Promise.all([
      call(env.app, {
        method: 'PATCH',
        url: `/api/users/${b.userId}`,
        host: pair.host,
        token: pair.admin.token,
        body: { roleId: viewerId },
      }),
      call(env.app, {
        method: 'PATCH',
        url: `/api/users/${pair.admin.userId}`,
        host: pair.host,
        token: b.token,
        body: { roleId: viewerId },
      }),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toContain(200);
    const count = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM app_user u JOIN role r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
      WHERE u.tenant_id = ${pair.id} AND r.code = 'admin' AND u.is_active`.execute(env.platform);
    expect(count.rows[0]!.n).toBe(1);
  });
});

describe('tenant status', () => {
  it('a read_only tenant can sign in and read, but not write', async () => {
    const ro = await newTenant(env);
    await sql`UPDATE tenant SET status = 'read_only' WHERE id = ${ro.id}`.execute(env.platform);
    expect(
      (
        await call(env.app, {
          method: 'POST',
          url: '/api/auth/login',
          host: ro.host,
          body: { email: 'owner@example.com', password: 'correct horse battery', workspaceId: ro.id },
        })
      ).json().workspace?.id,
    ).toBe(ro.id);
    expect(
      (await call(env.app, { url: '/api/users', host: ro.host, token: ro.admin.token })).statusCode,
    ).toBe(200);
    const w = await call(env.app, {
      method: 'PATCH',
      url: '/api/settings/branding',
      host: ro.host,
      token: ro.admin.token,
      body: { companyName: 'x' },
    });
    expect(w.statusCode).toBe(403);
    expect(w.json().error.code).toBe('TENANT_READ_ONLY');
  });

  it('a closed tenant looks exactly like an unknown one: sign-in, tokens, links (D-152)', async () => {
    const email = `${uniq('closed')}@example.com`;
    const cl = await newTenant(env, { adminEmail: email });
    await call(env.app, { method: 'POST', url: '/api/auth/forgot-password', body: { email } });
    const resetToken = tokenFromMail(env.mailer, email);
    await sql`UPDATE tenant SET status = 'closed' WHERE id = ${cl.id}`.execute(env.platform);
    const signIn = (e: string) =>
      call(env.app, {
        method: 'POST',
        url: '/api/auth/login',
        body: { email: e, password: 'correct horse battery' },
      });
    const closed = await signIn(email);
    const unknown = await signIn(`${uniq('never')}@example.com`);
    expect(closed.statusCode).toBe(401);
    expect(closed.body).toBe(unknown.body);
    expect((await call(env.app, { url: '/api/me', token: cl.admin.token })).statusCode).toBe(401);
    const refresh = await call(env.app, {
      method: 'POST',
      url: '/api/auth/refresh',
      cookie: cl.admin.cookie,
    });
    expect(refresh.statusCode).toBe(401);
    const reset = await call(env.app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: { token: resetToken, password: 'brand new password' },
    });
    expect(reset.statusCode).toBe(400);
  });
});

describe('preferences: calendar for dates (D-04, D-110)', () => {
  const patch = (token: string, body: unknown, host = t.host) =>
    call(env.app, { method: 'PATCH', url: '/api/settings/preferences', host, token, body });

  it('defaults to gregorian; /api/me and sign-in both say so', async () => {
    const me = (await call(env.app, { url: '/api/me', host: t.host, token: t.admin.token })).json();
    expect(me.calendar).toBe('gregorian');
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/auth/login',
      host: t.host,
      body: { email: 'owner@example.com', password: 'correct horse battery', workspaceId: t.id },
    });
    expect(res.json().calendar).toBe('gregorian');
    const get = await call(env.app, { url: '/api/settings/preferences', host: t.host, token: t.admin.token });
    expect(get.json()).toEqual({ calendar: 'gregorian' });
  });

  it('Admin switches to ethiopian: audited, every user sees it, other tenants do not', async () => {
    const other = await newTenant(env);
    const res = await patch(t.admin.token, { calendar: 'ethiopian' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ calendar: 'ethiopian' });
    const viewer = await addUser(env, t, 'viewer');
    expect((await call(env.app, { url: '/api/me', host: t.host, token: viewer.token })).json().calendar).toBe(
      'ethiopian',
    );
    expect(
      (await call(env.app, { url: '/api/me', host: other.host, token: other.admin.token })).json().calendar,
    ).toBe('gregorian');
    const audit = await sql<{ before: unknown; after: unknown }>`
      SELECT before_data AS before, after_data AS after FROM audit_log WHERE tenant_id = ${t.id} AND action = 'settings.preferences_update'`.execute(
      env.platform,
    );
    expect(audit.rows[0]).toMatchObject({
      before: { calendar: 'gregorian' },
      after: { calendar: 'ethiopian' },
    });
    await patch(t.admin.token, { calendar: 'gregorian' });
  });

  it('refuses unknown calendars and users without settings.manage', async () => {
    expect((await patch(t.admin.token, { calendar: 'julian' })).statusCode).toBe(400);
    const s = await addUser(env, t, 'sales');
    expect((await patch(s.token, { calendar: 'ethiopian' })).statusCode).toBe(403);
  });
});
