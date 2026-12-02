// D-149 step 1: the language each user sees the screens in (docs/plans/amharic.md).
// Per user, starting from the company default (from the signup language). Amharic can be chosen only while
// AMHARIC_UI is on (the default since 2026-12-01, Q22; it can still be switched off).
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { createTenant } from '../src/platform/tenants';
import {
  addUser,
  call,
  hostOf,
  login,
  newTenant,
  PASSWORD,
  startTestApp,
  tokenFromMail,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let withAm: Handler; // same database, AMHARIC_UI=on
let noAm: Handler; // same database, AMHARIC_UI=off
let t: TestTenant;

beforeAll(async () => {
  env = await startTestApp();
  withAm = createHandler({ ...env.deps, config: { ...env.config, amharicUi: true } });
  noAm = createHandler({ ...env.deps, config: { ...env.config, amharicUi: false } });
  t = await newTenant(env);
});
afterAll(async () => env?.close());

const me = async (app: Handler, host: string, token: string) =>
  (await call(app, { url: '/api/me', host, token })).json();
const setLang = (app: Handler, host: string, token: string, body: unknown) =>
  call(app, { method: 'PATCH', url: '/api/me/language', host, token, body });

describe('language per user (D-149)', () => {
  it('starts in English; /api/me, sign-in and the public sign-in info say so', async () => {
    const m = await me(noAm, t.host, t.admin.token);
    expect(m.language).toBe('en');
    expect(m.languages).toEqual(['en']); // AMHARIC_UI=off
    const signIn = await call(noAm, {
      method: 'POST',
      url: '/api/auth/login',
      host: t.host,
      body: { email: 'owner@example.com', password: PASSWORD, workspaceId: t.id },
    });
    expect(signIn.json()).toMatchObject({ language: 'en', languages: ['en'] });
    const pub = (await call(noAm, { url: '/api/public/branding', host: t.host })).json();
    expect(pub.languages).toEqual(['en']);
    const pubAm = (await call(withAm, { url: '/api/public/branding', host: t.host })).json();
    expect(pubAm.languages).toEqual(['en', 'am']);
  });

  it('refuses Amharic while AMHARIC_UI is off, and unknown languages always', async () => {
    const off = await setLang(noAm, t.host, t.admin.token, { language: 'am' });
    expect(off.statusCode).toBe(400);
    expect(off.json().error.code).toBe('LANGUAGE_NOT_AVAILABLE');
    expect((await setLang(withAm, t.host, t.admin.token, { language: 'fr' })).statusCode).toBe(400);
    // A user id in the body is refused: a user only ever changes their own language.
    const s = await addUser(env, t, 'sales');
    const other = await setLang(withAm, t.host, t.admin.token, { language: 'am', userId: s.userId });
    expect(other.statusCode).toBe(400);
    expect((await me(env.app, t.host, t.admin.token)).language).toBe('en');
  });

  it('any signed-in user changes their own language: audited, others unchanged', async () => {
    const viewer = await addUser(env, t, 'viewer');
    const res = await setLang(withAm, t.host, viewer.token, { language: 'am' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ language: 'am' });
    expect((await me(withAm, t.host, viewer.token)).language).toBe('am');
    expect((await me(withAm, t.host, t.admin.token)).language).toBe('en');
    const audit = await sql<{ entity_id: string; before: unknown; after: unknown }>`
      SELECT entity_id, before_data AS before, after_data AS after FROM audit_log
      WHERE tenant_id = ${t.id} AND action = 'user.language_update'`.execute(env.platform);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      entity_id: viewer.userId,
      before: { language: 'en' },
      after: { language: 'am' },
    });
    // Saving the same value again changes nothing and writes no audit row.
    await setLang(withAm, t.host, viewer.token, { language: 'am' });
    const again =
      await sql`SELECT 1 FROM audit_log WHERE tenant_id = ${t.id} AND action = 'user.language_update'`.execute(
        env.platform,
      );
    expect(again.rows).toHaveLength(1);
    // While Amharic is hidden the stored choice is kept, but the screens are English.
    expect((await me(noAm, t.host, viewer.token)).language).toBe('en');
    // Back to English works even while Amharic is hidden.
    expect((await setLang(noAm, t.host, viewer.token, { language: 'en' })).statusCode).toBe(200);
  });

  it('a company that signed up in Amharic: first Admin and invited users start in Amharic', async () => {
    const subdomain = `am${Date.now().toString(36)}`;
    const email = 'abebe@example.com';
    const created = await createTenant(
      env.platform,
      env.config,
      { subdomain, companyName: 'Abebe Trading', adminEmail: email, adminName: 'Abebe' },
      { language: 'am' },
    );
    await env.mailer.send(created.mail);
    const host = hostOf(subdomain);
    const accept = await call(env.app, {
      method: 'POST',
      url: '/api/auth/accept-invite',
      host,
      body: { token: tokenFromMail(env.mailer, email), password: PASSWORD },
    });
    expect(accept.statusCode).toBe(200);
    const admin = await login(env, host, email);
    expect((await me(withAm, host, admin.token)).language).toBe('am');
    const tenantRow = await sql<{ default_language: string }>`
      SELECT default_language FROM tenant WHERE id = ${created.tenantId}`.execute(env.platform);
    expect(tenantRow.rows[0]!.default_language).toBe('am');
    const invited = await addUser(env, { id: created.tenantId, subdomain, host, admin }, 'sales');
    expect((await me(withAm, host, invited.token)).language).toBe('am');
    // An English company's new users stay English.
    expect((await me(withAm, t.host, (await addUser(env, t, 'sales')).token)).language).toBe('en');
  });
});
