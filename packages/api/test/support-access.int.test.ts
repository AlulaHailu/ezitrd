// Platform admin console, step 7 (D-153, plan §3.9): support access with the business's consent.
// No grant / ended / other business = 404; any write with a support token refused; every opened page in BOTH logs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { supportViewAuditor } from '../src/platform/admin/support';
import { createAccount } from '../src/platform/admin/accounts';
import { createAdminHandler } from '../src/platform/admin/handler';
import { base32Decode, totpAt } from '../src/platform/admin/totp';
import { call, newTenant, startTestApp, uniq, type TestEnv, type TestTenant } from './helpers';

let env: TestEnv;
let app: Handler;
let nowMs = Date.now();
let owner: { token: string; id: string };
let support: { token: string; id: string };
const PW = 'staff password 12345';

async function login(role: 'owner' | 'support') {
  const email = `${uniq('sa')}@ezitrd.test`;
  const made = await createAccount(env.platform, env.config, { email, fullName: `Staff ${role}`, role });
  const start = await call(app, {
    method: 'POST',
    url: '/api/admin/auth/setup/start',
    body: { token: made.setupToken },
  });
  const key = base32Decode(start.json().secret);
  const code = () => totpAt(key, (nowMs += 30_000) / 1000);
  await call(app, {
    method: 'POST',
    url: '/api/admin/auth/setup/finish',
    body: { token: made.setupToken, password: PW, code: code() },
  });
  const s1 = await call(app, { method: 'POST', url: '/api/admin/auth/login', body: { email, password: PW } });
  const s2 = await call(app, {
    method: 'POST',
    url: '/api/admin/auth/verify',
    body: { challenge: s1.json().challenge, code: code() },
  });
  return { token: s2.json().accessToken as string, id: s2.json().admin.id as string };
}

beforeAll(async () => {
  env = await startTestApp();
  const admin = createAdminHandler({
    config: env.config,
    mailer: env.mailer,
    passwords: env.deps.passwords,
    platform: env.platform,
    clock: () => nowMs,
  });
  // As the live server: each page support opens also goes into the console's audit log (platform pool).
  app = createHandler({ ...env.deps, onSupportView: supportViewAuditor(env.platform) }, { admin });
  owner = await login('owner');
  support = await login('support');
});
afterAll(async () => env?.close());

const biz = (t: TestTenant, method: 'GET' | 'POST', url: string, body?: unknown) =>
  call(app, {
    method,
    url,
    host: t.host,
    token: t.admin.token,
    body: body ?? (method === 'POST' ? {} : undefined),
  });
const grant = (t: TestTenant, reason?: string) =>
  biz(t, 'POST', '/api/settings/support-access', reason ? { reason } : {});
const openView = (who: { token: string }, tenantId: string) =>
  call(app, {
    method: 'POST',
    url: `/api/admin/businesses/${tenantId}/support-view`,
    token: who.token,
    body: {},
  });
const asSupport = (token: string, method: 'GET' | 'POST', url: string, body?: unknown) =>
  call(app, { method, url, token, body: body ?? (method === 'POST' ? {} : undefined) });
const renew = (token: string) =>
  call(app, { method: 'POST', url: '/api/admin/support/renew', body: { token } });

describe('the business gives and takes back access', () => {
  it('the grant lasts 24 h, shows in the status, one open at a time, audited', async () => {
    const t = await newTenant(env);
    const g = await grant(t, 'Cannot post a sale');
    expect(g.statusCode).toBe(201);
    const s = (await biz(t, 'GET', '/api/settings/support-access')).json();
    expect(s.grant.reason).toBe('Cannot post a sale');
    const hours = (Date.parse(s.grant.until) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    await grant(t); // again: still one open grant
    const open = await env.platform
      .selectFrom('support_grant')
      .select('id')
      .where('tenant_id', '=', t.id)
      .where('ended_at', 'is', null)
      .execute();
    expect(open).toHaveLength(1);
    const a = await env.platform
      .selectFrom('audit_log')
      .select('id')
      .where('tenant_id', '=', t.id)
      .where('action', '=', 'support_access.grant')
      .execute();
    expect(a.length).toBeGreaterThan(0);
  });

  it('only settings.manage may grant', async () => {
    const t = await newTenant(env);
    const { addUser } = await import('./helpers');
    const sales = await addUser(env, t, 'sales');
    const r = await call(app, {
      method: 'POST',
      url: '/api/settings/support-access',
      token: sales.token,
      body: {},
    });
    expect(r.statusCode).toBe(403);
  });

  it('ending it works and is audited; /api/me tells the business (for the banner)', async () => {
    const t = await newTenant(env);
    expect((await biz(t, 'GET', '/api/me')).json().supportAccessUntil).toBeNull();
    await grant(t);
    expect((await biz(t, 'GET', '/api/me')).json().supportAccessUntil).toBeTruthy();
    expect((await biz(t, 'POST', '/api/settings/support-access/end')).statusCode).toBe(204);
    expect((await biz(t, 'GET', '/api/me')).json().supportAccessUntil).toBeNull();
    const a = await env.platform
      .selectFrom('audit_log')
      .select('id')
      .where('tenant_id', '=', t.id)
      .where('action', '=', 'support_access.end')
      .execute();
    expect(a.length).toBe(1);
  });
});

describe('staff open a business only while a grant is open', () => {
  it("no grant = 404; an ended grant = 404; another business's grant gives nothing", async () => {
    const a = await newTenant(env);
    const b = await newTenant(env);
    expect((await openView(owner, a.id)).statusCode).toBe(404);
    await grant(a);
    expect((await openView(support, b.id)).statusCode).toBe(404); // A's grant is no grant for B
    expect((await openView(support, a.id)).statusCode).toBe(200);
    await biz(a, 'POST', '/api/settings/support-access/end');
    expect((await openView(owner, a.id)).statusCode).toBe(404);
  });

  it('needs a console session; a business token is refused', async () => {
    const t = await newTenant(env);
    await grant(t);
    const r = await call(app, {
      method: 'POST',
      url: `/api/admin/businesses/${t.id}/support-view`,
      body: {},
    });
    expect(r.statusCode).toBe(401);
    expect((await openView({ token: t.admin.token }, t.id)).statusCode).toBe(401);
  });

  it('an expired grant (past its 24 h) = 404', async () => {
    const t = await newTenant(env);
    await grant(t);
    await env.platform
      .updateTable('support_grant')
      .set({ granted_at: new Date(Date.now() - 48 * 3_600_000), until: new Date(Date.now() - 1000) })
      .where('tenant_id', '=', t.id)
      .execute();
    expect((await openView(owner, t.id)).statusCode).toBe(404);
  });

  it('a closed business = 404', async () => {
    const t = await newTenant(env);
    await grant(t);
    await env.platform.updateTable('tenant').set({ status: 'closed' }).where('id', '=', t.id).execute();
    expect((await openView(owner, t.id)).statusCode).toBe(404);
  });
});

describe('what a support token can and cannot do', () => {
  it("reads the business's screens; every write is refused", async () => {
    const t = await newTenant(env);
    await grant(t);
    const v = (await openView(support, t.id)).json();
    expect(v.token).toBeTruthy();
    expect(v.tenantId).toBe(t.id);

    const me = await asSupport(v.token, 'GET', '/api/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().support.staffName).toBe('Staff support');
    expect(me.json().tenant.companyName).toContain('PLC');
    expect((await asSupport(v.token, 'GET', '/api/items')).statusCode).toBe(200);
    expect((await asSupport(v.token, 'GET', '/api/stores')).statusCode).toBe(200);

    for (const url of [
      '/api/stores',
      '/api/items',
      '/api/settings/support-access',
      '/api/settings/support-access/end',
    ]) {
      const r = await asSupport(v.token, 'POST', url, { name: 'X', code: 'X1' });
      expect(r.statusCode, url).toBe(403);
      expect(r.json().error.code, url).toBe('SUPPORT_READ_ONLY');
    }
    const p = await call(app, { method: 'PATCH', url: '/api/settings/branding', token: v.token, body: {} });
    expect(p.statusCode).toBe(403);
    const stores = await env.platform
      .selectFrom('store')
      .select('name')
      .where('tenant_id', '=', t.id)
      .execute();
    expect(stores.map((s) => s.name)).not.toContain('X');
    const g = await env.platform
      .selectFrom('support_grant')
      .select('ended_at')
      .where('tenant_id', '=', t.id)
      .executeTakeFirstOrThrow();
    expect(g.ended_at).toBeNull();
  });

  it('cannot download the whole business as an export', async () => {
    const t = await newTenant(env);
    await grant(t);
    const v = (await openView(owner, t.id)).json();
    expect((await asSupport(v.token, 'GET', '/api/export')).statusCode).toBe(404);
  });

  it('works on a read-only business; stops at once when the business ends the grant', async () => {
    const t = await newTenant(env);
    await grant(t);
    await env.platform.updateTable('tenant').set({ status: 'read_only' }).where('id', '=', t.id).execute();
    const v = (await openView(owner, t.id)).json();
    expect((await asSupport(v.token, 'GET', '/api/items')).statusCode).toBe(200);
    await biz(t, 'POST', '/api/settings/support-access/end'); // allowed while read-only
    expect((await asSupport(v.token, 'GET', '/api/items')).statusCode).toBe(404);
    expect((await renew(v.token)).statusCode).toBe(404);
  });

  it('a support token is not a business or console token, and they are not support tokens', async () => {
    const t = await newTenant(env);
    await grant(t);
    const v = (await openView(owner, t.id)).json();
    expect((await call(app, { url: '/api/admin/me', token: v.token })).statusCode).toBe(401);
    expect((await asSupport(owner.token, 'GET', '/api/items')).statusCode).toBe(401);
    expect((await asSupport(t.admin.token, 'GET', '/api/items')).statusCode).toBe(200);
    expect((await renew(t.admin.token)).statusCode).toBe(401);
    expect((await renew(owner.token)).statusCode).toBe(401);
  });

  it('renew gives a fresh token while the grant lasts and the staff member is active', async () => {
    const t = await newTenant(env);
    await grant(t);
    const v = (await openView(support, t.id)).json();
    const r = await renew(v.token);
    expect(r.statusCode).toBe(200);
    expect((await asSupport(r.json().token, 'GET', '/api/items')).statusCode).toBe(200);
    await env.platform
      .updateTable('platform_admin')
      .set({ is_active: false })
      .where('id', '=', support.id)
      .execute();
    try {
      expect((await renew(v.token)).statusCode).toBe(401);
    } finally {
      await env.platform
        .updateTable('platform_admin')
        .set({ is_active: true })
        .where('id', '=', support.id)
        .execute();
    }
  });
});

describe('everything support opens is written down in both logs', () => {
  it('opening and each page: business log (the Admin sees the list) + console audit log', async () => {
    const t = await newTenant(env);
    await grant(t);
    const v = (await openView(support, t.id)).json();
    await asSupport(v.token, 'GET', '/api/items?search=secret-term');
    await asSupport(v.token, 'GET', '/api/stores');

    const log = (await biz(t, 'GET', '/api/settings/support-access')).json().log as {
      staffName: string;
      path: string;
    }[];
    const paths = log.map((l) => l.path);
    expect(paths).toContain('/api/items');
    expect(paths).toContain('/api/stores');
    expect(JSON.stringify(log)).not.toContain('secret-term'); // no query string
    expect(log[0]!.staffName).toBe('Staff support');

    const platform = await env.platform
      .selectFrom('platform_audit')
      .select(['action', 'admin_id'])
      .where('target_tenant_id', '=', t.id)
      .execute();
    expect(platform.filter((p) => p.action === 'support.open_view')).toHaveLength(1);
    expect(platform.filter((p) => p.action === 'support.view').length).toBeGreaterThanOrEqual(2);
    expect(platform.every((p) => p.admin_id === support.id)).toBe(true);

    const own = await env.platform
      .selectFrom('audit_log')
      .select('action')
      .where('tenant_id', '=', t.id)
      .where('action', '=', 'support_access.open')
      .execute();
    expect(own).toHaveLength(1);
  });

  it('a refused write is not logged as a page opened', async () => {
    const t = await newTenant(env);
    await grant(t);
    const v = (await openView(support, t.id)).json();
    await asSupport(v.token, 'POST', '/api/stores', { name: 'Z', code: 'Z1' });
    const rows = await env.platform
      .selectFrom('support_access_log')
      .select('path')
      .where('tenant_id', '=', t.id)
      .execute();
    expect(rows.map((r) => r.path)).not.toContain('/api/stores');
  });

  it("a business cannot see or end another business's grant or log (RLS)", async () => {
    const a = await newTenant(env);
    const b = await newTenant(env);
    await grant(a);
    const v = (await openView(owner, a.id)).json();
    await asSupport(v.token, 'GET', '/api/items');
    const sb = (await biz(b, 'GET', '/api/settings/support-access')).json();
    expect(sb.grant).toBeNull();
    expect(sb.log).toEqual([]);
    await biz(b, 'POST', '/api/settings/support-access/end');
    const still = await env.platform
      .selectFrom('support_grant')
      .select('ended_at')
      .where('tenant_id', '=', a.id)
      .executeTakeFirstOrThrow();
    expect(still.ended_at).toBeNull();
  });
});
