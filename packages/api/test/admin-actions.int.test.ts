// Platform admin console, step 4 (D-153): the actions. Each one: the change, BOTH audit rows, refused for support
// where it is owner-only, refused on a closed business where it makes no sense.
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { createAccount } from '../src/platform/admin/accounts';
import { createAdminHandler } from '../src/platform/admin/handler';
import { base32Decode, totpAt } from '../src/platform/admin/totp';
import { createTenant } from '../src/platform/tenants';
import { call, startTestApp, tokenFromMail, uniq, type TestEnv } from './helpers';

let env: TestEnv;
let app: Handler;
let nowMs = Date.now();
let owner: { token: string; email: string };
let support: { token: string; email: string };
const PW = 'staff password 12345';
const GOOD = 'a good password 123';

async function login(role: 'owner' | 'support') {
  const email = `${uniq('ac')}@ezitrd.test`;
  const made = await createAccount(env.platform, env.config, { email, fullName: 'Staff', role });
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
  return { token: s2.json().accessToken as string, email };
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
  app = createHandler(env.deps, { admin });
  owner = await login('owner');
  support = await login('support');
});
afterAll(async () => env?.close());

const post = (who: { token: string }, url: string, body?: unknown) =>
  call(app, { method: 'POST', url, token: who.token, body: body ?? {} });
async function business() {
  const code = uniq('ac');
  const c = await createTenant(env.platform, env.config, {
    subdomain: code,
    companyName: `${code} PLC`,
    adminEmail: `${code}@example.com`,
    adminName: 'Biz Owner',
  });
  return {
    id: c.tenantId,
    name: `${code} PLC`,
    email: `${code}@example.com`,
    adminUserId: c.adminUserId,
    inviteToken: /token=([A-Za-z0-9_-]+)/.exec(c.mail.text)![1]!,
  };
}
const tenant = (id: string) =>
  env.platform.selectFrom('tenant').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const setTenant = (id: string, v: Record<string, unknown>) =>
  env.platform.updateTable('tenant').set(v).where('id', '=', id).execute();
const audits = async (id: string, action: string) => ({
  tenant: await env.platform
    .selectFrom('audit_log')
    .select('id')
    .where('tenant_id', '=', id)
    .where('action', '=', action)
    .execute(),
  platform: await env.platform
    .selectFrom('platform_audit')
    .select('id')
    .where('target_tenant_id', '=', id)
    .where('action', '=', action)
    .execute(),
});
const expectBoth = async (id: string, action: string) => {
  const a = await audits(id, action);
  expect(a.tenant.length, `${action} in the business log`).toBeGreaterThan(0);
  expect(a.platform.length, `${action} in the console log`).toBeGreaterThan(0);
};
const acceptInvite = (token: string) =>
  call(app, { method: 'POST', url: '/api/auth/accept-invite', body: { token, password: GOOD } });

describe('who may do what', () => {
  it('every action needs a session; support is refused the owner-only ones', async () => {
    const b = await business();
    const ownerOnly: [string, unknown][] = [
      [`/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' }],
      [`/api/admin/businesses/${b.id}/extend-trial`, { days: 5 }],
      [`/api/admin/businesses/${b.id}/change-plan`, { plan: 'business' }],
      [`/api/admin/businesses/${b.id}/status`, { to: 'closed', reason: 'x', confirmName: b.name }],
      [`/api/admin/payments/${b.id}/void`, { reason: 'x' }],
      [`/api/admin/signups/${b.id}/discard`, { reason: 'x' }],
      [`/api/admin/signups/${b.id}/resend`, {}],
      [`/api/admin/signups/${b.id}/activate`, { plan: 'starter', period: 'month' }],
    ];
    for (const [u, body] of ownerOnly) {
      expect((await call(app, { method: 'POST', url: u, body })).statusCode, u).toBe(401);
      expect((await post(support, u, body)).statusCode, u).toBe(403);
    }
    expect((await tenant(b.id)).status).toBe('trial');
  });
});

describe('record payment', () => {
  it('payment row + active + both audit rows; refused on a closed business', async () => {
    const b = await business();
    const r = await post(owner, `/api/admin/businesses/${b.id}/payment`, {
      plan: 'starter',
      period: 'month',
      reference: 'TXN-1',
    });
    expect(r.statusCode).toBe(200);
    expect((await tenant(b.id)).status).toBe('active');
    const rows = await env.platform
      .selectFrom('subscription_payment')
      .select(['recorded_by', 'reference'])
      .where('tenant_id', '=', b.id)
      .execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.recorded_by).not.toBeNull();
    await expectBoth(b.id, 'payment.record');

    await post(owner, `/api/admin/businesses/${b.id}/status`, {
      to: 'closed',
      reason: 'left',
      confirmName: b.name,
    });
    const again = await post(owner, `/api/admin/businesses/${b.id}/payment`, {
      plan: 'starter',
      period: 'month',
    });
    expect(again.statusCode).toBe(409);
  });

  it('void: reason required, row kept, both audit rows', async () => {
    const b = await business();
    await post(owner, `/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' });
    const p = await env.platform
      .selectFrom('subscription_payment')
      .select('id')
      .where('tenant_id', '=', b.id)
      .executeTakeFirstOrThrow();
    expect((await post(owner, `/api/admin/payments/${p.id}/void`, {})).statusCode).toBe(400);
    expect(
      (await post(owner, `/api/admin/payments/${p.id}/void`, { reason: 'wrong business' })).statusCode,
    ).toBe(200);
    const row = await env.platform
      .selectFrom('subscription_payment')
      .select('voided_at')
      .where('id', '=', p.id)
      .executeTakeFirstOrThrow();
    expect(row.voided_at).not.toBeNull();
    await expectBoth(b.id, 'payment.void');
  });
});

describe('trial and plan', () => {
  it('extend: from the later of now and the end; an ended trial is a trial again; a paying business is refused', async () => {
    const b = await business();
    const end = new Date(Date.now() + 3 * 86_400_000);
    await setTenant(b.id, { status: 'trial', trial_ends_at: end });
    expect((await post(owner, `/api/admin/businesses/${b.id}/extend-trial`, { days: 10 })).statusCode).toBe(
      200,
    );
    const t = await tenant(b.id);
    expect(Math.round((t.trial_ends_at!.getTime() - end.getTime()) / 86_400_000)).toBe(10);
    await expectBoth(b.id, 'tenant.trial_extended');

    await setTenant(b.id, { status: 'read_only', trial_ends_at: new Date(Date.now() - 86_400_000) });
    expect((await post(owner, `/api/admin/businesses/${b.id}/extend-trial`, { days: 7 })).statusCode).toBe(
      200,
    );
    const t2 = await tenant(b.id);
    expect(t2.status).toBe('trial');
    expect(Math.round((t2.trial_ends_at!.getTime() - Date.now()) / 86_400_000)).toBe(7);

    expect((await post(owner, `/api/admin/businesses/${b.id}/extend-trial`, { days: 0 })).statusCode).toBe(
      400,
    );
    expect((await post(owner, `/api/admin/businesses/${b.id}/extend-trial`, { days: 91 })).statusCode).toBe(
      400,
    );
    await post(owner, `/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' });
    expect((await post(owner, `/api/admin/businesses/${b.id}/extend-trial`, { days: 5 })).statusCode).toBe(
      409,
    );
  });

  it('change plan: only the plan; existing periods untouched; same plan 409; unknown 404', async () => {
    const b = await business();
    await post(owner, `/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' });
    const before = await env.platform
      .selectFrom('subscription')
      .select(['id', 'period_end'])
      .where('tenant_id', '=', b.id)
      .execute();
    expect(
      (await post(owner, `/api/admin/businesses/${b.id}/change-plan`, { plan: 'business' })).statusCode,
    ).toBe(200);
    const plan = await sql<{
      code: string;
    }>`SELECT p.code FROM tenant t JOIN plan p ON p.id = t.plan_id WHERE t.id = ${b.id}`.execute(
      env.platform,
    );
    expect(plan.rows[0]!.code).toBe('business');
    const after = await env.platform
      .selectFrom('subscription')
      .select(['id', 'period_end'])
      .where('tenant_id', '=', b.id)
      .execute();
    expect(after).toEqual(before);
    expect(
      (await post(owner, `/api/admin/businesses/${b.id}/change-plan`, { plan: 'business' })).statusCode,
    ).toBe(409);
    expect(
      (await post(owner, `/api/admin/businesses/${b.id}/change-plan`, { plan: 'nope' })).statusCode,
    ).toBe(404);
    await expectBoth(b.id, 'tenant.plan_changed');
  });
});

describe('status: read-only, close, reopen', () => {
  it('needs a reason and the typed name; reopen goes back to what is paid or running', async () => {
    const b = await business();
    await setTenant(b.id, { status: 'trial', trial_ends_at: new Date(Date.now() + 5 * 86_400_000) });
    const url = `/api/admin/businesses/${b.id}/status`;
    expect((await post(owner, url, { to: 'read_only', confirmName: b.name })).statusCode).toBe(400); // no reason
    expect(
      (await post(owner, url, { to: 'read_only', reason: 'asked', confirmName: 'wrong' })).statusCode,
    ).toBe(400);
    expect((await tenant(b.id)).status).toBe('trial');

    expect(
      (await post(owner, url, { to: 'read_only', reason: 'asked', confirmName: b.name })).statusCode,
    ).toBe(200);
    expect((await tenant(b.id)).status).toBe('read_only');
    await expectBoth(b.id, 'tenant.set_read_only');
    expect(
      (await post(owner, url, { to: 'read_only', reason: 'again', confirmName: b.name })).statusCode,
    ).toBe(409);

    expect((await post(owner, url, { to: 'reopen', reason: 'sorted' })).statusCode).toBe(200);
    expect((await tenant(b.id)).status).toBe('trial'); // the trial is still running

    expect((await post(owner, url, { to: 'closed', reason: 'left', confirmName: b.name })).statusCode).toBe(
      200,
    );
    const closed = await tenant(b.id);
    expect(closed.status).toBe('closed');
    expect(closed.closed_at).not.toBeNull();
    await expectBoth(b.id, 'tenant.closed');
    expect((await post(owner, url, { to: 'read_only', reason: 'x', confirmName: b.name })).statusCode).toBe(
      409,
    );

    expect((await post(owner, url, { to: 'reopen', reason: 'back' })).statusCode).toBe(200);
    const re = await tenant(b.id);
    expect(re.status).toBe('trial');
    expect(re.closed_at).toBeNull();
    await expectBoth(b.id, 'tenant.reopened');
  });

  it('reopen with nothing paid and no trial: closed becomes read-only, read-only stays refused; paid becomes active', async () => {
    const b = await business();
    await setTenant(b.id, { status: 'closed', closed_at: new Date(), trial_ends_at: null });
    const url = `/api/admin/businesses/${b.id}/status`;
    expect((await post(owner, url, { to: 'reopen', reason: 'back' })).statusCode).toBe(200);
    expect((await tenant(b.id)).status).toBe('read_only');
    expect((await post(owner, url, { to: 'reopen', reason: 'again' })).statusCode).toBe(409);
    await post(owner, `/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' });
    await setTenant(b.id, { status: 'read_only' });
    expect((await post(owner, url, { to: 'reopen', reason: 'paid' })).statusCode).toBe(200);
    expect((await tenant(b.id)).status).toBe('active');
  });
});

describe('help for the business users (support may)', () => {
  it('resend invite: only while no password is chosen; the new link works and the old one stops', async () => {
    const b = await business();
    const url = `/api/admin/businesses/${b.id}/users/${b.adminUserId}`;
    const first = b.inviteToken;
    const r = await post(support, `${url}/resend-invite`);
    expect(r.statusCode).toBe(200);
    expect(r.json().emailSent).toBe(true);
    const second = tokenFromMail(env.mailer, b.email);
    expect(second).not.toBe(first);
    expect((await acceptInvite(first)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await acceptInvite(second)).statusCode).toBe(200);
    await expectBoth(b.id, 'user.invite_resent');
    expect((await post(support, `${url}/resend-invite`)).statusCode).toBe(409); // already accepted
  });

  it('reset email: only after the invite is accepted; the link works', async () => {
    const b = await business();
    const url = `/api/admin/businesses/${b.id}/users/${b.adminUserId}`;
    expect((await post(support, `${url}/reset-email`)).statusCode).toBe(409); // invite pending
    await acceptInvite(b.inviteToken);
    expect((await post(support, `${url}/reset-email`)).statusCode).toBe(200);
    const t = tokenFromMail(env.mailer, b.email);
    const done = await call(app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: { token: t, password: 'another good one 456' },
    });
    expect(done.statusCode).toBeLessThan(300);
    await expectBoth(b.id, 'user.reset_email_sent');
  });

  it('unlock clears the lockout; a user of another business is 404', async () => {
    const b = await business();
    const other = await business();
    await env.platform
      .updateTable('app_user')
      .set({ failed_attempts: 5, locked_until: new Date(Date.now() + 3_600_000) })
      .where('id', '=', b.adminUserId)
      .execute();
    expect(
      (await post(support, `/api/admin/businesses/${other.id}/users/${b.adminUserId}/unlock`)).statusCode,
    ).toBe(404);
    expect(
      (await post(support, `/api/admin/businesses/${b.id}/users/${b.adminUserId}/unlock`)).statusCode,
    ).toBe(200);
    const u = await env.platform
      .selectFrom('app_user')
      .select(['failed_attempts', 'locked_until'])
      .where('id', '=', b.adminUserId)
      .executeTakeFirstOrThrow();
    expect(u.failed_attempts).toBe(0);
    expect(u.locked_until).toBeNull();
    await expectBoth(b.id, 'user.unlocked');
  });

  it('refused on a closed business', async () => {
    const b = await business();
    await setTenant(b.id, { status: 'closed' });
    expect(
      (await post(support, `/api/admin/businesses/${b.id}/users/${b.adminUserId}/resend-invite`)).statusCode,
    ).toBe(409);
    expect(
      (await post(support, `/api/admin/businesses/${b.id}/users/${b.adminUserId}/unlock`)).statusCode,
    ).toBe(409);
  });
});

describe('notes and follow-ups', () => {
  it('add, list, finish; audited in the console log; the app role cannot read the table', async () => {
    const b = await business();
    const url = `/api/admin/businesses/${b.id}/notes`;
    expect((await post(support, url, { body: '   ' })).statusCode).toBe(400);
    const r = await post(support, url, { body: 'Called, pays Friday', followUp: '2036-06-20' });
    expect(r.statusCode).toBe(200);
    const list = await call(app, { method: 'GET', url, token: support.token });
    expect(list.json().notes).toHaveLength(1);
    expect(list.json().notes[0]).toMatchObject({
      body: 'Called, pays Friday',
      followUp: '2036-06-20',
      doneAt: null,
    });
    expect((await post(support, `/api/admin/notes/${r.json().id}/done`)).statusCode).toBe(200);
    expect((await post(support, `/api/admin/notes/${r.json().id}/done`)).statusCode).toBe(404);
    expect((await audits(b.id, 'note.add')).platform.length).toBe(1);
    await expect(sql`SELECT 1 FROM tenant_note`.execute(env.db)).rejects.toThrow();
  });
});

describe('signups', () => {
  const signup = async (o: { confirmed: boolean; plan?: string }) => {
    const code = uniq('sg');
    const row = await env.platform
      .insertInto('pending_signup')
      .values({
        company_name: `${code} Ltd`,
        subdomain: code,
        email: `${code}@example.com`,
        full_name: 'Sig Nup',
        token_hash: uniq('h'),
        expires_at: new Date(Date.now() + 86_400_000),
        email_confirmed_at: o.confirmed ? new Date() : null,
        plan_code: o.plan ?? null,
        billing_period: o.plan ? 'month' : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: row.id, email: `${code}@example.com` };
  };

  it('resend: only unconfirmed', async () => {
    const s = await signup({ confirmed: false });
    const r = await post(owner, `/api/admin/signups/${s.id}/resend`);
    expect(r.statusCode).toBe(200);
    expect(r.json().emailSent).toBe(true);
    const mail = [...env.mailer.sent].reverse().find((m) => m.to === s.email)!;
    expect(mail.text).toContain('/signup/confirm?token=');
    const c = await signup({ confirmed: true, plan: 'starter' });
    expect((await post(owner, `/api/admin/signups/${c.id}/resend`)).statusCode).toBe(409);
  });

  it('discard: reason required, row removed, console audit', async () => {
    const s = await signup({ confirmed: false });
    expect((await post(owner, `/api/admin/signups/${s.id}/discard`, {})).statusCode).toBe(400);
    expect((await post(owner, `/api/admin/signups/${s.id}/discard`, { reason: 'spam' })).statusCode).toBe(
      200,
    );
    expect(
      await env.platform.selectFrom('pending_signup').select('id').where('id', '=', s.id).execute(),
    ).toHaveLength(0);
    const a = await env.platform
      .selectFrom('platform_audit')
      .select('id')
      .where('entity_id', '=', s.id)
      .where('action', '=', 'signup.discard')
      .execute();
    expect(a).toHaveLength(1);
    expect((await post(owner, `/api/admin/signups/${s.id}/discard`, { reason: 'spam' })).statusCode).toBe(
      404,
    );
  });

  it('activate: a held paid signup becomes an active business with a payment row, an invite and both logs', async () => {
    const s = await signup({ confirmed: true, plan: 'starter' });
    const r = await post(owner, `/api/admin/signups/${s.id}/activate`, {
      plan: 'starter',
      period: 'month',
      reference: 'CBE-77',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().created).toBe(true);
    const t = await tenant(r.json().tenantId);
    expect(t.status).toBe('active');
    const p = await env.platform
      .selectFrom('subscription_payment')
      .select(['recorded_by', 'reference'])
      .where('tenant_id', '=', t.id)
      .executeTakeFirstOrThrow();
    expect(p.reference).toBe('CBE-77');
    expect(p.recorded_by).not.toBeNull();
    await expectBoth(t.id, 'payment.record');
    expect(env.mailer.sent.some((m) => m.to === s.email)).toBe(true);
    const u = await signup({ confirmed: false });
    expect(
      (await post(owner, `/api/admin/signups/${u.id}/activate`, { plan: 'starter', period: 'month' }))
        .statusCode,
    ).toBe(404);
  });
});
