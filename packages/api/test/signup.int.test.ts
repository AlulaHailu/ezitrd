// Self-signup on the landing site (D-17, D-147): request -> email link -> confirm (trial: workspace at once;
// paid: held until billing:activate), trial end -> read-only. D-152: no address field; the server makes an internal
// workspace code from the business name, and signup answers on any host. Real Postgres, real handle().
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { createApexHandler } from '../src/platform/apex';
import { activatePlan, expireTrials, workspaceCodeBase, type Outbox } from '../src/platform/signup';
import { call, login, newTenant, PASSWORD, startTestApp, tokenFromMail, uniq, type TestEnv } from './helpers';

let env: TestEnv;
let app: Handler;
const APEX = 'ezitrd.test';

beforeAll(async () => {
  env = await startTestApp();
  // The test handler with the landing-site API, as runtime.ts builds it for the live server.
  app = createHandler(env.deps, {
    apex: createApexHandler({ config: env.config, mailer: env.mailer, platform: env.platform }),
  });
});
afterAll(async () => env?.close());

let ipN = 0;
/** A fresh client IP per test so the per-IP limits of one test never touch another. */
const freshIp = () => `10.20.${Math.floor(++ipN / 250)}.${(ipN % 250) + 1}`;

function form(over: Record<string, unknown> = {}) {
  return {
    business: 'Abebe Trading PLC',
    name: 'Abebe Kebede',
    phone: '+251911234567',
    email: `${uniq('su')}@example.com`,
    acceptedTerms: true,
    language: 'en',
    ...over,
  };
}
const signup = (body: unknown, ip = freshIp(), host = APEX) =>
  call(app, { method: 'POST', url: '/api/signup', host, body, ip });
const confirm = (token: string, ip = freshIp()) =>
  call(app, { method: 'POST', url: '/api/signup/confirm', host: APEX, body: { token }, ip });

/** The workspace code of the newest signup request for this email (D-152: made by the server). */
const pendingCode = async (email: string) =>
  (
    await env.platform
      .selectFrom('pending_signup')
      .select('subdomain')
      .where('email', '=', email)
      .orderBy('created_at', 'desc')
      .executeTakeFirstOrThrow()
  ).subdomain;

const tenantRow = (subdomain: string) =>
  env.platform
    .selectFrom('tenant')
    .select(['id', 'status', 'trial_ends_at', 'plan_id', 'company_name'])
    .where('subdomain', '=', subdomain)
    .executeTakeFirst();

describe('trial signup', () => {
  it('request -> email -> confirm creates the workspace (30-day trial) and the Admin sets a password', async () => {
    const f = form();
    const res = await signup(f);
    expect(res.statusCode).toBe(202);
    const code = await pendingCode(f.email);
    expect(code).toMatch(/^abebe-trading-plc-[a-z2-9]{4}$/); // internal workspace code from the business name
    expect(await tenantRow(code)).toBeUndefined(); // nothing is created before the link is clicked
    const mail = [...env.mailer.sent].reverse().find((m) => m.to === f.email)!;
    expect(mail.text).toContain(`http://${APEX}/signup/confirm?token=`);
    expect(mail.text).not.toContain(code); // the person never needs the code

    const signupToken = tokenFromMail(env.mailer, f.email);
    const c = await confirm(signupToken);
    expect(c.statusCode).toBe(200);
    const r = c.json();
    expect(r.status).toBe('trial');
    expect(r.workspace).toBe(code);
    expect(r.business).toBe('Abebe Trading PLC');
    expect(r.next).toMatch(/^http:\/\/ezitrd\.test\/accept-invite\?token=/); // one address for every business

    const t = (await tenantRow(code))!;
    expect(t.status).toBe('trial');
    expect(t.company_name).toBe('Abebe Trading PLC');
    const days = (new Date(t.trial_ends_at as unknown as string).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    const inviteToken = new URL(r.next).searchParams.get('token')!;
    const accept = await call(app, {
      method: 'POST',
      url: '/api/auth/accept-invite',
      body: { token: inviteToken, password: PASSWORD },
    });
    expect(accept.statusCode).toBe(200);
    const s = await login(env, APEX, f.email);
    expect(s.token).toBeTruthy();
    const me = (await call(app, { url: '/api/me', token: s.token })).json();
    expect(me.tenant.subdomain).toBe(code);

    // The link works once.
    expect((await confirm(signupToken)).statusCode).toBe(410);
  });

  it('signed up in Amharic: the workspace and its Admin start in Amharic (D-149); English stays English', async () => {
    const langOf = async (subdomain: string) =>
      await env.platform
        .selectFrom('tenant as t')
        .innerJoin('app_user as u', 'u.tenant_id', 't.id')
        .select(['t.default_language', 'u.language'])
        .where('t.subdomain', '=', subdomain)
        .executeTakeFirstOrThrow();
    const am = form({ language: 'am' });
    expect((await signup(am)).statusCode).toBe(202);
    const amRes = await confirm(tokenFromMail(env.mailer, am.email));
    expect(amRes.statusCode).toBe(200);
    expect(await langOf(amRes.json().workspace)).toEqual({ default_language: 'am', language: 'am' });
    const en = form();
    await signup(en);
    const enRes = await confirm(tokenFromMail(env.mailer, en.email));
    expect(await langOf(enRes.json().workspace)).toEqual({ default_language: 'en', language: 'en' });
  });

  it('a confirmation link cannot be used twice', async () => {
    const f = form();
    await signup(f);
    const token = [...env.mailer.sent]
      .reverse()
      .find((m) => m.to === f.email)!
      .text.match(/token=([A-Za-z0-9_-]+)/)![1]!;
    expect((await confirm(token)).statusCode).toBe(200);
    expect((await confirm(token)).statusCode).toBe(410);
  });

  it('an expired link is refused and creates nothing', async () => {
    const f = form();
    await signup(f);
    const token = tokenFromMail(env.mailer, f.email);
    const code = await pendingCode(f.email);
    await env.platform
      .updateTable('pending_signup')
      .set({ expires_at: sql<Date>`now() - interval '1 minute'` })
      .where('subdomain', '=', code)
      .execute();
    expect((await confirm(token)).statusCode).toBe(410);
    expect(await tenantRow(code)).toBeUndefined();
  });
});

describe('workspace codes (D-152) and validation', () => {
  it('the code comes from the business name: latin letters and digits, a letter first, "ws" when nothing is left', () => {
    expect(workspaceCodeBase('Abebe Trading PLC')).toBe('abebe-trading-plc');
    expect(workspaceCodeBase('  Café & Sons, Ltd. ')).toBe('cafe-sons-ltd');
    expect(workspaceCodeBase('9 Lives Import')).toBe('w9-lives-import');
    expect(workspaceCodeBase('ሰላም ንግድ')).toBe('ws');
    expect(workspaceCodeBase('A very long business name for testing')).toBe('a-very-long-business');
  });

  it('the same business name twice gets two different codes; an address sent by an old form is ignored', async () => {
    const a = form({ business: 'Twin Name Trading' });
    const b = form({ business: 'Twin Name Trading', workspace: 'admin' });
    expect((await signup(a)).statusCode).toBe(202);
    expect((await signup(b)).statusCode).toBe(202);
    const [ca, cb] = [await pendingCode(a.email), await pendingCode(b.email)];
    expect(ca).toMatch(/^twin-name-trading-[a-z2-9]{4}$/);
    expect(cb).toMatch(/^twin-name-trading-[a-z2-9]{4}$/);
    expect(ca).not.toBe(cb);
  });

  it('terms not accepted, bad email or bad phone -> 422', async () => {
    expect((await signup(form({ acceptedTerms: false }))).statusCode).toBe(422);
    const e = await signup(form({ email: 'not-an-email' }));
    expect(e.statusCode).toBe(422);
    expect(e.json().error.field).toBe('email');
    expect((await signup(form({ phone: '+25191' }))).statusCode).toBe(422);
    expect((await signup(form({ phone: '' }))).statusCode).toBe(202);
  });

  it('the same person asking again replaces the old link; someone else with the same details has their own', async () => {
    const f = form();
    await signup(f);
    const first = tokenFromMail(env.mailer, f.email);
    const otherEmail = `${uniq('other')}@example.com`;
    expect((await signup({ ...f, email: otherEmail })).statusCode).toBe(202);
    const others = tokenFromMail(env.mailer, otherEmail);

    expect((await signup(f)).statusCode).toBe(202);
    const second = tokenFromMail(env.mailer, f.email);
    expect(second).not.toBe(first);
    expect((await confirm(first)).statusCode).toBe(410);
    expect((await confirm(second)).statusCode).toBe(200);
    expect((await confirm(others)).statusCode).toBe(200); // untouched by f asking again
  });

  it('honeypot filled: answers like a success, stores nothing and sends nothing', async () => {
    const f = form({ website: 'http://spam.example' });
    const before = env.mailer.sent.length;
    expect((await signup(f)).statusCode).toBe(202);
    expect(env.mailer.sent.length).toBe(before);
    const rows = await env.platform
      .selectFrom('pending_signup')
      .select('id')
      .where('email', '=', f.email)
      .execute();
    expect(rows).toHaveLength(0);
  });

  it('per-email limit: the 6th request in an hour is refused', async () => {
    const email = `${uniq('many')}@example.com`;
    for (let i = 0; i < 5; i++) expect((await signup(form({ email }))).statusCode).toBe(202);
    expect((await signup(form({ email }))).statusCode).toBe(429);
  });

  it('per-IP limit: 10 requests per hour', async () => {
    const ip = freshIp();
    for (let i = 0; i < 10; i++) await signup(form(), ip);
    const res = await signup(form(), ip);
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeTruthy();
  });
});

describe('pay first (no trial)', () => {
  it('confirm holds the address and creates no workspace; billing:activate creates it active', async () => {
    const f = form({ plan: 'business', period: 'year' });
    expect((await signup(f)).statusCode).toBe(202);
    const token = tokenFromMail(env.mailer, f.email);
    const c = await confirm(token);
    expect(c.statusCode).toBe(200);
    const code = await pendingCode(f.email);
    expect(c.json()).toMatchObject({
      status: 'awaiting_payment',
      workspace: code,
      business: 'Abebe Trading PLC',
      plan: 'Business',
      period: 'year',
      amount: '24900.00',
    });
    expect(await tenantRow(code)).toBeUndefined();
    const heldMail = [...env.mailer.sent].reverse().find((m) => m.to === f.email)!;
    expect(heldMail.subject).toBe('Your EziTrd signup for Abebe Trading PLC is confirmed');
    expect(heldMail.text).toContain(`reference ${code}`); // the owner matches the payment to it

    // Clicking again shows the same page and sends nothing new.
    const n = env.mailer.sent.length;
    expect((await confirm(token)).json().status).toBe('awaiting_payment');
    expect(env.mailer.sent.length).toBe(n);

    // The same person signing up again does not throw away the confirmed, held signup.
    expect((await signup(f)).statusCode).toBe(202);
    expect((await confirm(token)).json().status).toBe('awaiting_payment');

    const outbox: Outbox = { mails: [] };
    const a = await activatePlan(
      env.platform,
      env.config,
      { workspace: code, plan: 'business', period: 'year', from: '2026-12-01' },
      outbox,
    );
    expect(a.created).toBe(true);
    expect(a.periodEnd).toBe('2027-12-01');
    const t = (await tenantRow(code))!;
    expect(t.status).toBe('active');
    expect(t.trial_ends_at).toBeNull();
    expect(t.plan_id).toBeTruthy();
    expect(outbox.mails[0]!.to).toBe(f.email);
    expect(outbox.mails[0]!.text).toContain('/accept-invite?token=');
    // The held link is spent.
    expect((await confirm(token)).statusCode).toBe(410);
  });

  it('an unconfirmed paid signup cannot be activated', async () => {
    const f = form({ plan: 'starter', period: 'month' });
    await signup(f);
    const code = await pendingCode(f.email);
    await expect(
      activatePlan(
        env.platform,
        env.config,
        { workspace: code, plan: 'starter', period: 'month' },
        { mails: [] },
      ),
    ).rejects.toThrow(/No workspace/);
  });
});

describe('trial end and activation of an existing workspace', () => {
  it('a trial past its end becomes read-only (audited); paying makes it active again', async () => {
    const f = form();
    await signup(f);
    const code = (await confirm(tokenFromMail(env.mailer, f.email))).json().workspace as string;
    const t = (await tenantRow(code))!;
    await env.platform
      .updateTable('tenant')
      .set({ trial_ends_at: sql<Date>`now() - interval '1 minute'` })
      .where('id', '=', t.id)
      .execute();
    expect(await expireTrials(env.platform)).toBeGreaterThanOrEqual(1);
    expect((await tenantRow(code))!.status).toBe('read_only');
    const audit = await env.platform
      .selectFrom('audit_log')
      .select('action')
      .where('tenant_id', '=', t.id)
      .where('action', '=', 'tenant.trial_ended')
      .execute();
    expect(audit).toHaveLength(1);

    const a = await activatePlan(
      env.platform,
      env.config,
      { workspace: code, plan: 'starter', period: 'month', from: '2026-12-31' },
      { mails: [] },
    );
    expect(a.created).toBe(false);
    expect(a.periodEnd).toBe('2027-01-31');
    expect((await tenantRow(code))!.status).toBe('active');
  });

  it('hand-made tenants (no trial end) never expire', async () => {
    const t = await newTenant(env, { subdomain: uniq('hand') });
    await expireTrials(env.platform);
    expect((await tenantRow(t.subdomain))!.status).toBe('trial');
  });
});

describe('paths, not hosts (D-152)', () => {
  it('signup answers on any host; "find my workspace" is gone (sign-in finds the business)', async () => {
    for (const host of [APEX, `www.${APEX}`, `old-tenant.${APEX}`])
      expect((await signup(form(), freshIp(), host)).statusCode).toBe(202);
    const find = await call(app, {
      method: 'POST',
      url: '/api/auth/find-workspace',
      body: { email: 'x@example.com' },
      ip: freshIp(),
    });
    expect(find.statusCode).toBe(404);
  });

  it('a wrong method on a signup path is 404; other routes are untouched by the signup handler', async () => {
    expect((await call(app, { url: '/api/signup', ip: freshIp() })).statusCode).toBe(404); // GET
    expect((await call(app, { url: '/api/me', ip: freshIp() })).statusCode).toBe(401); // a normal signed-in route
    expect((await call(app, { url: '/api/public/branding', ip: freshIp() })).statusCode).toBe(200);
  });

  it('without the signup handler (as before D-147) the signup paths are 404', async () => {
    expect((await signup(form(), freshIp())).statusCode).toBe(202);
    const res = await call(env.app, { method: 'POST', url: '/api/signup', host: APEX, body: form() });
    expect(res.statusCode).toBe(404);
  });
});

describe('email could not be sent', () => {
  it('signup answers 503 with a clear message (not "check your email"); a retry with the same details works', async () => {
    const failing = createHandler(env.deps, {
      apex: createApexHandler({
        config: env.config,
        platform: env.platform,
        mailer: {
          send: async () => {
            throw new Error('connect ECONNREFUSED 127.0.0.1:1025');
          },
        },
      }),
    });
    const f = form();
    const res = await call(failing, {
      method: 'POST',
      url: '/api/signup',
      host: APEX,
      body: f,
      ip: freshIp(),
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('EMAIL_NOT_SENT');
    expect(res.json().error.message).toMatch(/could not send/i);

    // Mail works again: the same person signs up again with the same address (their old request is replaced).
    expect((await signup(f)).statusCode).toBe(202);
    expect((await confirm(tokenFromMail(env.mailer, f.email))).statusCode).toBe(200);
  });
});
