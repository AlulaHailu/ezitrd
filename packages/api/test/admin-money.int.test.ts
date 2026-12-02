// Platform admin console, step 5 (D-153): Income, Plans, settings (VAT, holidays), staff. Owner only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { createAccount } from '../src/platform/admin/accounts';
import { createAdminHandler } from '../src/platform/admin/handler';
import { base32Decode, totpAt } from '../src/platform/admin/totp';
import { createTenant } from '../src/platform/tenants';
import { call, startTestApp, uniq, type TestEnv } from './helpers';

let env: TestEnv;
let app: Handler;
let nowMs = Date.now();
let owner: { token: string; email: string };
let support: { token: string; email: string };
const PW = 'staff password 12345';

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
const get = (who: { token: string }, url: string) => call(app, { method: 'GET', url, token: who.token });
async function business() {
  const code = uniq('mn');
  const c = await createTenant(env.platform, env.config, {
    subdomain: code,
    companyName: `${code} PLC`,
    adminEmail: `${code}@example.com`,
    adminName: 'Biz Owner',
  });
  return { id: c.tenantId, name: `${code} PLC` };
}
const platformAudit = (action: string) =>
  env.platform.selectFrom('platform_audit').select('id').where('action', '=', action).execute();
const setVat = (over: Record<string, unknown> = {}) =>
  post(owner, '/api/admin/settings', {
    vatRegistered: false,
    vatNumber: null,
    vatFrom: null,
    vatRatePct: '15',
    vatThreshold: null,
    restDay: 0,
    graceWorkingDays: 3,
    ...over,
  });
type Pay = { id: string; tenantId: string; net: string; vat: string; total: string; voided: boolean };

describe('owner only', () => {
  it('support is refused every step-5 route, a stranger gets 401', async () => {
    const routes: [string, string, unknown?][] = [
      ['GET', '/api/admin/income'],
      ['GET', '/api/admin/income/csv'],
      ['GET', '/api/admin/settings'],
      ['POST', '/api/admin/settings', {}],
      ['POST', '/api/admin/settings/holidays', { day: '2027-01-01', name: 'x' }],
      ['POST', '/api/admin/settings/holidays/remove', { day: '2027-01-01' }],
      ['GET', '/api/admin/plans'],
      ['POST', '/api/admin/plans/starter', { priceMonthly: '1', priceYearly: null, active: true }],
      ['POST', '/api/admin/tax-defaults/vat', { ratePct: '15' }],
      ['POST', '/api/admin/staff', { email: 'a@b.co', fullName: 'A', role: 'support' }],
      ['POST', '/api/admin/staff/00000000-0000-4000-8000-000000000000/active', { active: false }],
    ];
    for (const [method, url, body] of routes) {
      expect((await call(app, { method: method as 'GET', url, body })).statusCode, url).toBe(401);
      expect(
        (await call(app, { method: method as 'GET', url, token: support.token, body })).statusCode,
        url,
      ).toBe(403);
    }
  });
});

describe('income', () => {
  it('page totals = csv totals = the payment rows; a voided payment drops out but stays listed', async () => {
    await setVat();
    const a = await business();
    const b = await business();
    const p1 = await post(owner, `/api/admin/businesses/${a.id}/payment`, {
      plan: 'starter',
      period: 'month',
      reference: 'R-1',
    });
    const p2 = await post(owner, `/api/admin/businesses/${b.id}/payment`, {
      plan: 'business',
      period: 'year',
      reference: 'R-2,"x"',
    });
    expect(p1.statusCode).toBe(200);
    expect(p2.statusCode).toBe(200);

    const r = (await get(owner, '/api/admin/income')).json();
    const mine: Pay[] = r.payments.filter((p: Pay) => [a.id, b.id].includes(p.tenantId));
    expect(mine).toHaveLength(2);
    const cents = (x: string) => Math.round(Number(x) * 100);
    expect(cents(r.totals.net)).toBe(
      r.payments.filter((x: Pay) => !x.voided).reduce((s: number, x: Pay) => s + cents(x.net), 0),
    );
    const monthRow = r.months.find((m: { month: string }) => m.month === r.month);
    expect(monthRow.net).toBe(r.totals.net);
    expect(
      r.byPlan.some((x: { plan: string; period: string }) => x.plan === 'business' && x.period === 'year'),
    ).toBe(true);

    // recurring income counts a year as net / 12 (24,900 / 12 = 2,075)
    expect(Number(r.months.at(-1).mrr)).toBeGreaterThanOrEqual(990 + 2075);

    const csv = (await get(owner, '/api/admin/income/csv')).json();
    expect(csv.filename).toBe(`ezitrd-payments-${r.month}.csv`);
    expect(csv.csv.startsWith('﻿Date,Business')).toBe(true);
    expect(csv.csv).toContain('"R-2,""x"""'); // quoted and escaped
    const last = csv.csv.trim().split('\r\n').at(-1)!.split(',');
    expect(last[4]).toBe(r.totals.net);

    const payId = mine.find((p) => p.tenantId === a.id)!.id;
    expect(
      (await post(owner, `/api/admin/payments/${payId}/void`, { reason: 'entered twice' })).statusCode,
    ).toBe(200);
    const r2 = (await get(owner, '/api/admin/income')).json();
    expect(cents(r2.totals.net)).toBe(cents(r.totals.net) - 99000);
    expect(r2.payments.find((p: Pay) => p.id === payId).voided).toBe(true);
    expect((await get(owner, '/api/admin/income/csv')).json().csv).toContain('voided: entered twice');
  });

  it('a bad month is 400; other months are empty, not an error', async () => {
    expect((await get(owner, '/api/admin/income?month=2026-13')).statusCode).toBe(400);
    const r = (await get(owner, '/api/admin/income?month=2019-01')).json();
    expect(r.payments).toEqual([]);
    expect(r.totals.total).toBe('0.00');
  });

  it('overdue lists a grace business with what it would owe', async () => {
    const a = await business();
    await post(owner, `/api/admin/businesses/${a.id}/payment`, { plan: 'starter', period: 'month' });
    await env.platform.updateTable('tenant').set({ status: 'grace' }).where('id', '=', a.id).execute();
    const r = (await get(owner, '/api/admin/income')).json();
    const row = r.overdue.find((o: { tenantId: string }) => o.tenantId === a.id);
    expect(row.owes).toBe('990.00');
    expect(row.status).toBe('grace');
  });
});

describe('settings', () => {
  it('VAT on needs a number and a date; valid values are saved, audited, and used by the next payment', async () => {
    expect((await setVat({ vatRegistered: true })).statusCode).toBe(422);
    expect((await setVat({ vatRatePct: '150' })).statusCode).toBe(422);
    expect((await setVat({ vatThreshold: '-5' })).statusCode).toBe(422);
    expect((await setVat({ restDay: 9 })).statusCode).toBe(422);
    expect((await setVat({ graceWorkingDays: 31 })).statusCode).toBe(422);
    const before = (await platformAudit('platform_setting.update')).length;
    const saved = await setVat({
      vatRegistered: true,
      vatNumber: 'TIN-123',
      vatFrom: '2020-01-01',
      vatRatePct: '15',
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().vatRegistered).toBe(true);
    expect((await platformAudit('platform_setting.update')).length).toBe(before + 1);

    const b = await business();
    await post(owner, `/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' });
    const r = (await get(owner, '/api/admin/income')).json();
    const p: Pay = r.payments.find((x: Pay) => x.tenantId === b.id);
    expect([p.net, p.vat, p.total]).toEqual(['990.00', '148.50', '1138.50']);
    expect(r.vatRegistered).toBe(true);
    await setVat();
  });

  it('holidays: add, rename by adding again, remove; bad days refused; audited', async () => {
    expect(
      (await post(owner, '/api/admin/settings/holidays', { day: '2027-02-30', name: 'x' })).statusCode,
    ).toBe(422);
    expect(
      (await post(owner, '/api/admin/settings/holidays', { day: '2027-09-11', name: ' ' })).statusCode,
    ).toBe(422);
    const r = await post(owner, '/api/admin/settings/holidays', { day: '2027-09-11', name: 'Enkutatash' });
    expect(r.json().holidays).toContainEqual({ day: '2027-09-11', name: 'Enkutatash' });
    const r2 = await post(owner, '/api/admin/settings/holidays', { day: '2027-09-11', name: 'New Year' });
    expect(r2.json().holidays.filter((h: { day: string }) => h.day === '2027-09-11')).toEqual([
      { day: '2027-09-11', name: 'New Year' },
    ]);
    const gone = await post(owner, '/api/admin/settings/holidays/remove', { day: '2027-09-11' });
    expect(gone.json().holidays.some((h: { day: string }) => h.day === '2027-09-11')).toBe(false);
    expect((await post(owner, '/api/admin/settings/holidays/remove', { day: '2027-09-11' })).statusCode).toBe(
      404,
    );
    expect((await platformAudit('platform_holiday.add')).length).toBeGreaterThanOrEqual(2);
    expect((await platformAudit('platform_holiday.remove')).length).toBeGreaterThanOrEqual(1);
  });

  it('the VAT threshold warns from 80 % on the Overview, only for the owner, and only while not registered', async () => {
    const b = await business();
    await post(owner, `/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' });
    const collected = Number((await get(owner, '/api/admin/income')).json().vatWatch.collected12m);
    const kinds = async (who: { token: string }) =>
      ((await get(who, '/api/admin/overview')).json().attention as { kind: string }[]).map((x) => x.kind);
    await setVat({ vatThreshold: String(Math.ceil(collected / 0.85)) });
    expect((await get(owner, '/api/admin/income')).json().vatWatch.warn).toBe(true);
    expect(await kinds(owner)).toContain('vat_watch');
    expect(await kinds(support)).not.toContain('vat_watch');
    await setVat({ vatThreshold: String(collected * 10) });
    expect(await kinds(owner)).not.toContain('vat_watch');
    await setVat();
  });
});

describe('plans', () => {
  it('a price change applies to new payments only; old rows keep their amount; audited', async () => {
    const a = await business();
    await post(owner, `/api/admin/businesses/${a.id}/payment`, { plan: 'starter', period: 'month' });
    const list = (await get(owner, '/api/admin/plans')).json();
    expect(list.plans.find((p: { code: string }) => p.code === 'starter').priceMonthly).toBe('990.00');
    const upd = await post(owner, '/api/admin/plans/starter', {
      priceMonthly: '1100',
      priceYearly: '11000',
      active: true,
    });
    expect(upd.statusCode).toBe(200);
    const b = await business();
    await post(owner, `/api/admin/businesses/${b.id}/payment`, { plan: 'starter', period: 'month' });
    const pays: Pay[] = (await get(owner, '/api/admin/income')).json().payments;
    expect(pays.find((p) => p.tenantId === a.id)!.net).toBe('990.00');
    expect(pays.find((p) => p.tenantId === b.id)!.net).toBe('1100.00');
    expect((await platformAudit('plan.update')).length).toBeGreaterThan(0);
    await post(owner, '/api/admin/plans/starter', { priceMonthly: '990', priceYearly: '9900', active: true });
  });

  it('bad prices and unknown plans are refused', async () => {
    const ok = { priceYearly: null, active: true };
    expect((await post(owner, '/api/admin/plans/starter', { priceMonthly: '0', ...ok })).statusCode).toBe(
      422,
    );
    expect((await post(owner, '/api/admin/plans/starter', { priceMonthly: 'abc', ...ok })).statusCode).toBe(
      422,
    );
    expect((await post(owner, '/api/admin/plans/nope', { priceMonthly: '5', ...ok })).statusCode).toBe(404);
  });

  it('platform tax defaults can be changed; only vat and withholding exist', async () => {
    const r = await post(owner, '/api/admin/tax-defaults/withholding', { ratePct: '2.5' });
    expect(r.json().taxDefaults.find((t: { kind: string }) => t.kind === 'withholding')).toMatchObject({
      ratePct: '2.5000',
      name: 'Withholding 2.5%',
    });
    expect((await post(owner, '/api/admin/tax-defaults/other', { ratePct: '1' })).statusCode).toBe(404);
    expect((await post(owner, '/api/admin/tax-defaults/vat', { ratePct: '150' })).statusCode).toBe(422);
    await post(owner, '/api/admin/tax-defaults/withholding', { ratePct: '3' });
  });
});

describe('staff', () => {
  it('invite makes an account with a one-time link and an email; a bad address is refused', async () => {
    const email = `${uniq('st')}@ezitrd.test`;
    const r = await post(owner, '/api/admin/staff', { email, fullName: 'New Person', role: 'support' });
    expect(r.statusCode).toBe(200);
    expect(r.json().setupLink).toContain('/admin/setup?token=');
    expect(r.json().emailSent).toBe(true);
    const row = await env.platform
      .selectFrom('platform_admin')
      .select(['role', 'is_active'])
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(row.role).toBe('support');
    expect((await platformAudit('staff.invite')).length).toBeGreaterThan(0);
    expect(
      (await post(owner, '/api/admin/staff', { email: 'no-at-sign', fullName: 'x', role: 'support' }))
        .statusCode,
    ).toBe(409);
  });

  it('deactivate ends their sessions at once, reactivate restores; not yourself', async () => {
    const other = await login('support');
    const me = (await get(other, '/api/admin/me')).json();
    expect((await get(other, '/api/admin/overview')).statusCode).toBe(200);
    expect((await post(owner, `/api/admin/staff/${me.id}/active`, { active: false })).statusCode).toBe(200);
    expect((await get(other, '/api/admin/overview')).statusCode).toBe(401);
    expect((await post(owner, `/api/admin/staff/${me.id}/active`, { active: true })).statusCode).toBe(200);
    expect((await platformAudit('staff.deactivate')).length).toBeGreaterThan(0);

    const ownerId = (await get(owner, '/api/admin/me')).json().id;
    expect((await post(owner, `/api/admin/staff/${ownerId}/active`, { active: false })).statusCode).toBe(409);
    expect(
      (await post(owner, '/api/admin/staff/00000000-0000-4000-8000-000000000000/active', { active: false }))
        .statusCode,
    ).toBe(404);
  });
});

describe('follow-ups on the Overview', () => {
  it('a due note shows from its day until marked done; a future one does not; support sees it too', async () => {
    const b = await business();
    const day = (n: number) => new Date(nowMs + n * 86_400_000).toISOString().slice(0, 10);
    const due = await post(owner, `/api/admin/businesses/${b.id}/notes`, {
      body: 'Call about payment',
      followUp: day(-1),
    });
    await post(owner, `/api/admin/businesses/${b.id}/notes`, { body: 'Later', followUp: day(10) });
    const items = (j: { attention: { kind: string; tenantId: string; detail: string }[] }) =>
      j.attention.filter((x) => x.kind === 'follow_up' && x.tenantId === b.id);
    for (const who of [owner, support]) {
      const got = items((await get(who, '/api/admin/overview')).json());
      expect(got).toHaveLength(1);
      expect(got[0]!.detail).toBe('Call about payment');
    }
    await post(owner, `/api/admin/notes/${due.json().id}/done`, {});
    expect(items((await get(owner, '/api/admin/overview')).json())).toHaveLength(0);
  });
});
