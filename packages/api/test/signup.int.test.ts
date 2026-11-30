// Self-signup on the landing site (D-17, D-147): request -> email link -> confirm (trial: workspace at once;
// paid: held until billing:activate), find my workspace, trial end -> read-only. Real Postgres, real handle().
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { createApexHandler } from '../src/platform/apex';
import { activatePlan, expireTrials, type Outbox } from '../src/platform/signup';
import {
  call,
  hostOf,
  login,
  newTenant,
  PASSWORD,
  startTestApp,
  tokenFromMail,
  uniq,
  type TestEnv,
} from './helpers';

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
  const ws = uniq('ws');
  return {
    business: 'Abebe Trading PLC',
    name: 'Abebe Kebede',
    phone: '+251911234567',
    email: `${ws}@example.com`,
    workspace: ws,
    acceptedTerms: true,
    language: 'en',
    ...over,
  };
}
const signup = (body: unknown, ip = freshIp(), host = APEX) =>
  call(app, { method: 'POST', url: '/api/signup', host, body, ip });
const confirm = (token: string, ip = freshIp()) =>
  call(app, { method: 'POST', url: '/api/signup/confirm', host: APEX, body: { token }, ip });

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
    expect(await tenantRow(f.workspace)).toBeUndefined(); // nothing is created before the link is clicked
    const mail = [...env.mailer.sent].reverse().find((m) => m.to === f.email)!;
    expect(mail.text).toContain(`http://${APEX}/signup/confirm?token=`);

    const signupToken = tokenFromMail(env.mailer, f.email);
    const c = await confirm(signupToken);
    expect(c.statusCode).toBe(200);
    const r = c.json();
    expect(r.status).toBe('trial');
    expect(r.next).toMatch(new RegExp(`^http://${f.workspace}\\.ezitrd\\.test/accept-invite\\?token=`));

    const t = (await tenantRow(f.workspace))!;
    expect(t.status).toBe('trial');
    expect(t.company_name).toBe('Abebe Trading PLC');
    const days = (new Date(t.trial_ends_at as unknown as string).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    const host = hostOf(f.workspace);
    const inviteToken = new URL(r.next).searchParams.get('token')!;
    const accept = await call(app, {
      method: 'POST',
      url: '/api/auth/accept-invite',
      host,
      body: { token: inviteToken, password: PASSWORD },
    });
    expect(accept.statusCode).toBe(200);
    const s = await login(env, host, f.email);
    expect(s.token).toBeTruthy();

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
    expect((await confirm(tokenFromMail(env.mailer, am.email))).statusCode).toBe(200);
    expect(await langOf(am.workspace)).toEqual({ default_language: 'am', language: 'am' });
    const en = form();
    await signup(en);
    await confirm(tokenFromMail(env.mailer, en.email));
    expect(await langOf(en.workspace)).toEqual({ default_language: 'en', language: 'en' });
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
    await env.platform
      .updateTable('pending_signup')
      .set({ expires_at: sql<Date>`now() - interval '1 minute'` })
      .where('subdomain', '=', f.workspace)
      .execute();
    expect((await confirm(token)).statusCode).toBe(410);
    expect(await tenantRow(f.workspace)).toBeUndefined();
  });
});

describe('validation and taken addresses', () => {
  it('bad, reserved and taken addresses answer under the workspace field', async () => {
    const digit = await signup(form({ workspace: '9lives' }));
    expect(digit.statusCode).toBe(422);
    expect(digit.json().error.field).toBe('workspace');
    expect((await signup(form({ workspace: 'ab--cd' }))).json().error.field).toBe('workspace');

    const reserved = await signup(form({ workspace: 'admin' }));
    expect(reserved.statusCode).toBe(409);
    expect(reserved.json().error.field).toBe('workspace');

    const existing = await newTenant(env, { subdomain: uniq('taken') });
    const taken = await signup(form({ workspace: existing.subdomain }));
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toMatchObject({
      field: 'workspace',
      message: 'That address is taken. Try another.',
    });
  });

  it('terms not accepted, bad email or bad phone -> 422', async () => {
    expect((await signup(form({ acceptedTerms: false }))).statusCode).toBe(422);
    const e = await signup(form({ email: 'not-an-email' }));
    expect(e.statusCode).toBe(422);
    expect(e.json().error.field).toBe('email');
    expect((await signup(form({ phone: '+25191' }))).statusCode).toBe(422);
    expect((await signup(form({ phone: '' }))).statusCode).toBe(202);
  });

  it('an address someone else is signing up with is taken; the same person asking again replaces the old link', async () => {
    const f = form();
    await signup(f);
    const first = tokenFromMail(env.mailer, f.email);
    const other = await signup({ ...f, email: 'someone-else@example.com' });
    expect(other.statusCode).toBe(409);

    expect((await signup(f)).statusCode).toBe(202);
    const second = tokenFromMail(env.mailer, f.email);
    expect(second).not.toBe(first);
    expect((await confirm(first)).statusCode).toBe(410);
    expect((await confirm(second)).statusCode).toBe(200);
  });

  it('honeypot filled: answers like a success, stores nothing and sends nothing', async () => {
    const f = form({ website: 'http://spam.example' });
    const before = env.mailer.sent.length;
    expect((await signup(f)).statusCode).toBe(202);
    expect(env.mailer.sent.length).toBe(before);
    const rows = await env.platform
      .selectFrom('pending_signup')
      .select('id')
      .where('subdomain', '=', f.workspace)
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
    expect(c.json()).toMatchObject({
      status: 'awaiting_payment',
      workspace: f.workspace,
      plan: 'Business',
      period: 'year',
      amount: '24900.00',
    });
    expect(await tenantRow(f.workspace)).toBeUndefined();
    const reservedMail = [...env.mailer.sent].reverse().find((m) => m.to === f.email)!;
    expect(reservedMail.subject).toContain('reserved');

    // Clicking again shows the same page and sends nothing new.
    const n = env.mailer.sent.length;
    expect((await confirm(token)).json().status).toBe('awaiting_payment');
    expect(env.mailer.sent.length).toBe(n);

    // Nobody else can take the held address.
    expect((await signup(form({ workspace: f.workspace }))).statusCode).toBe(409);

    const outbox: Outbox = { mails: [] };
    const a = await activatePlan(
      env.platform,
      env.config,
      { workspace: f.workspace, plan: 'business', period: 'year', from: '2026-12-01' },
      outbox,
    );
    expect(a.created).toBe(true);
    expect(a.periodEnd).toBe('2027-12-01');
    const t = (await tenantRow(f.workspace))!;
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
    await expect(
      activatePlan(
        env.platform,
        env.config,
        { workspace: f.workspace, plan: 'starter', period: 'month' },
        { mails: [] },
      ),
    ).rejects.toThrow(/No workspace/);
  });
});

describe('trial end and activation of an existing workspace', () => {
  it('a trial past its end becomes read-only (audited); paying makes it active again', async () => {
    const f = form();
    await signup(f);
    await confirm(tokenFromMail(env.mailer, f.email));
    const t = (await tenantRow(f.workspace))!;
    await env.platform
      .updateTable('tenant')
      .set({ trial_ends_at: sql<Date>`now() - interval '1 minute'` })
      .where('id', '=', t.id)
      .execute();
    expect(await expireTrials(env.platform)).toBeGreaterThanOrEqual(1);
    expect((await tenantRow(f.workspace))!.status).toBe('read_only');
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
      { workspace: f.workspace, plan: 'starter', period: 'month', from: '2026-12-31' },
      { mails: [] },
    );
    expect(a.created).toBe(false);
    expect(a.periodEnd).toBe('2027-01-31');
    expect((await tenantRow(f.workspace))!.status).toBe('active');
  });

  it('hand-made tenants (no trial end) never expire', async () => {
    const t = await newTenant(env, { subdomain: uniq('hand') });
    await expireTrials(env.platform);
    expect((await tenantRow(t.subdomain))!.status).toBe('trial');
  });
});

describe('find my workspace', () => {
  it('emails the workspaces for a known address; the answer is the same for an unknown one', async () => {
    const email = `${uniq('finder')}@example.com`;
    const t = await newTenant(env, { subdomain: uniq('find'), adminEmail: email });
    const known = await call(app, {
      method: 'POST',
      url: '/api/auth/find-workspace',
      host: APEX,
      body: { email },
      ip: freshIp(),
    });
    const unknown = await call(app, {
      method: 'POST',
      url: '/api/auth/find-workspace',
      host: APEX,
      body: { email: 'nobody-here@example.com' },
      ip: freshIp(),
    });
    expect(known.statusCode).toBe(200);
    expect(unknown.statusCode).toBe(200);
    expect(known.body).toBe(unknown.body);
    const mail = [...env.mailer.sent]
      .reverse()
      .find((m) => m.to === email && m.subject.includes('workspaces'))!;
    expect(mail.text).toContain(`http://${t.subdomain}.ezitrd.test/login`);
    expect(env.mailer.sent.some((m) => m.to === 'nobody-here@example.com')).toBe(false);
  });
});

describe('hosts', () => {
  it('the apex answers only its own routes; tenant routes there are 404', async () => {
    for (const url of ['/api/me', '/api/public/branding', '/api/items'])
      expect((await call(app, { url, host: APEX, ip: freshIp() })).statusCode).toBe(404);
    expect((await call(app, { url: '/api/signup', host: APEX, ip: freshIp() })).statusCode).toBe(404); // GET
  });

  it('www is the same landing site; a tenant host has no signup route', async () => {
    expect((await signup(form(), freshIp(), `www.${APEX}`)).statusCode).toBe(202);
    const t = await newTenant(env, { subdomain: uniq('nosign') });
    expect((await signup(form(), freshIp(), t.host)).statusCode).toBe(404);
  });

  it('without the apex handler (as before D-147) the apex is 404', async () => {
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
