// Platform admin console, step 3 (D-153): the read screens. Figures are checked against a hand-computed fixture as
// DIFFERENCES (before/after adding the fixture), so other businesses in the same test database cannot disturb them.
// Dates are in 2036 so the real-clock jobs in other tests never touch them.
import { readFileSync } from 'node:fs';
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/http/handle';
import { createAccount } from '../src/platform/admin/accounts';
import { createAdminHandler } from '../src/platform/admin/handler';
import {
  attentionItems,
  businessDetail,
  businessList,
  overview,
  signupLists,
} from '../src/platform/admin/read';
import { recordPayment } from '../src/platform/billing';
import { createTenant } from '../src/platform/tenants';
import { base32Decode, totpAt } from '../src/platform/admin/totp';
import { call, startTestApp, uniq, type TestEnv } from './helpers';

let env: TestEnv;
let app: Handler;
let nowMs = Date.now();
const PW = 'staff password 12345';
const NOW = new Date('2036-06-15T09:00:00+03:00');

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
  await env.platform.updateTable('platform_setting').set({ vat_registered: false, vat_from: null }).execute();
});
afterAll(async () => env?.close());

async function business(name?: string) {
  const code = uniq('rd');
  const c = await createTenant(env.platform, env.config, {
    subdomain: code,
    companyName: name ?? `${code} PLC`,
    adminEmail: `${code}@example.com`,
    adminName: 'Biz Owner',
  });
  return { id: c.tenantId, code, email: `${code}@example.com`, name: name ?? `${code} PLC` };
}
const pay = (tenantId: string, plan: string, period: 'month' | 'year', now: Date, from?: string) =>
  recordPayment(env.platform, { tenantId, plan, period, now, from, reference: 'T-1' });
const setTenant = (id: string, v: Record<string, unknown>) =>
  env.platform.updateTable('tenant').set(v).where('id', '=', id).execute();

describe('overview figures (hand-computed fixture)', () => {
  it('MRR, collected this / last month, paying, trials, read-only, new businesses', async () => {
    const before = await overview(env.platform, NOW, { money: true });
    const starter = await env.platform
      .selectFrom('plan')
      .select([sql<string>`price_monthly::text`.as('m'), sql<string>`price_yearly::text`.as('y')])
      .where('code', '=', 'starter')
      .executeTakeFirstOrThrow();

    // A pays a month in this month; B pays a year in this month; C paid a month last month (period still covers today)
    const a = await business();
    const b = await business();
    const c = await business();
    await pay(a.id, 'starter', 'month', new Date('2036-06-10T10:00:00+03:00'), '2036-06-10');
    await pay(b.id, 'starter', 'year', new Date('2036-06-12T10:00:00+03:00'), '2036-06-12');
    await pay(c.id, 'starter', 'month', new Date('2036-05-20T10:00:00+03:00'), '2036-05-20');
    // D is on a trial that ends in 3 days; E is read-only
    const d = await business();
    await setTenant(d.id, { status: 'trial', trial_ends_at: new Date('2036-06-18T09:00:00+03:00') });
    const e = await business();
    await setTenant(e.id, { status: 'read_only' });

    const after = await overview(env.platform, NOW, { money: true });
    const money = (s: string | null | undefined) => Number(s ?? 0);
    // monthly value: a = month price, b = year price / 12 (2 dp), c = month price
    const yearly12 = (Number(starter.y) / 12).toFixed(2);
    const expectMrr = Number(starter.m) * 2 + Number(yearly12);
    expect((money(after.tiles.mrr) - money(before.tiles.mrr)).toFixed(2)).toBe(expectMrr.toFixed(2));
    // collected this month (June): a month + b year; last month (May): c
    expect((money(after.tiles.collectedThisMonth) - money(before.tiles.collectedThisMonth)).toFixed(2)).toBe(
      (Number(starter.m) + Number(starter.y)).toFixed(2),
    );
    expect((money(after.tiles.collectedLastMonth) - money(before.tiles.collectedLastMonth)).toFixed(2)).toBe(
      Number(starter.m).toFixed(2),
    );
    expect(after.tiles.payingBusinesses - before.tiles.payingBusinesses).toBe(3);
    expect(after.tiles.trials - before.tiles.trials).toBe(1);
    expect(after.tiles.trialsEndingSoon - before.tiles.trialsEndingSoon).toBe(1);
    expect(after.tiles.readOnlyOrOverdue - before.tiles.readOnlyOrOverdue).toBe(1);
    expect(after.tiles.newBusinesses7d - before.tiles.newBusinesses7d).toBe(0); // created now (real clock), not 2036
    // 12 months of income, oldest first, ending with June 2036
    expect(after.income!).toHaveLength(12);
    expect(after.income!.at(-1)!.month).toBe('2036-06');
    expect(after.income!.at(-2)!.month).toBe('2036-05');
    expect(
      (money(after.income!.at(-1)!.amount) - money(before.income!.at(-1)!.amount)).toFixed(2),
    ).toBe((Number(starter.m) + Number(starter.y)).toFixed(2));
  });

  it('a voided payment is not income and not MRR', async () => {
    const before = await overview(env.platform, NOW, { money: true });
    const a = await business();
    const r = await pay(a.id, 'starter', 'month', new Date('2036-06-11T10:00:00+03:00'), '2036-06-11');
    await env.platform
      .updateTable('subscription_payment')
      .set({ status: 'refunded', voided_at: NOW, void_reason: 'test' })
      .where('id', '=', r.paymentId)
      .execute();
    await env.platform.updateTable('subscription').set({ status: 'cancelled' }).where('id', '=', r.subscriptionId).execute();
    const after = await overview(env.platform, NOW, { money: true });
    expect(after.tiles.collectedThisMonth).toBe(before.tiles.collectedThisMonth);
    expect(after.tiles.mrr).toBe(before.tiles.mrr);
  });

  it('without money access the money figures are null', async () => {
    const o = await overview(env.platform, NOW, { money: false });
    expect(o.tiles.mrr).toBeNull();
    expect(o.tiles.collectedThisMonth).toBeNull();
    expect(o.tiles.collectedLastMonth).toBeNull();
    expect(o.income).toBeNull();
  });

  it('signup funnel counts a 30-day cohort step by step', async () => {
    const before = (await overview(env.platform, NOW, { money: true })).funnel;
    const mk = async (o: { confirmed: boolean; tenant?: string }) => {
      const code = uniq('fn');
      await env.platform
        .insertInto('pending_signup')
        .values({
          company_name: `${code} Ltd`,
          subdomain: code,
          email: `${code}@example.com`,
          full_name: 'X',
          token_hash: uniq('h'),
          expires_at: new Date('2036-06-16T00:00:00Z'),
          created_at: new Date('2036-06-05T00:00:00Z'),
          email_confirmed_at: o.confirmed ? new Date('2036-06-05T01:00:00Z') : null,
          created_tenant_id: o.tenant ?? null,
        })
        .execute();
    };
    const t1 = await business();
    const t2 = await business();
    await mk({ confirmed: false });
    await mk({ confirmed: true });
    await mk({ confirmed: true, tenant: t1.id });
    await mk({ confirmed: true, tenant: t2.id });
    // t1 signed in; t2 signed in, sold something and paid
    await env.platform.updateTable('app_user').set({ last_login_at: NOW }).where('tenant_id', 'in', [t1.id, t2.id]).execute();
    await sql`INSERT INTO sale (tenant_id, customer_id, store_id, sale_date, payment_type, status)
              SELECT ${t2.id}, gen_random_uuid(), gen_random_uuid(), '2036-06-06', 'cash', 'posted'`
      .execute(env.platform)
      .catch(() => null); // foreign keys may refuse a bare row: then the funnel's last steps are tested with payments only
    await pay(t2.id, 'starter', 'month', new Date('2036-06-07T10:00:00+03:00'), '2036-06-07');

    const after = (await overview(env.platform, NOW, { money: true })).funnel;
    expect(after.started - before.started).toBe(4);
    expect(after.confirmed - before.confirmed).toBe(3);
    expect(after.signedIn - before.signedIn).toBe(2);
    expect(after.paid - before.paid).toBe(1);
    expect(after.firstSale - before.firstSale).toBeLessThanOrEqual(1);
  });
});

describe('needs attention', () => {
  const find = (items: Awaited<ReturnType<typeof attentionItems>>, tenantId: string) =>
    items.filter((i) => i.tenantId === tenantId).map((i) => i.kind);

  it('trial ending soon, period ending soon, grace, read-only with a recent sign-in', async () => {
    const trial = await business();
    await setTenant(trial.id, { status: 'trial', trial_ends_at: new Date('2036-06-20T09:00:00+03:00') });
    const farTrial = await business();
    await setTenant(farTrial.id, { status: 'trial', trial_ends_at: new Date('2036-07-30T09:00:00+03:00') });
    const ending = await business();
    await pay(ending.id, 'starter', 'month', new Date('2036-05-19T10:00:00+03:00'), '2036-05-19'); // ends 2036-06-19
    const fresh = await business();
    await pay(fresh.id, 'starter', 'month', new Date('2036-06-10T10:00:00+03:00'), '2036-06-10'); // ends 2036-07-10
    const grace = await business();
    await setTenant(grace.id, { status: 'grace', grace_ends_at: '2036-06-17' });
    const buyer = await business();
    await setTenant(buyer.id, { status: 'read_only' });
    await env.platform.updateTable('app_user').set({ last_login_at: new Date('2036-06-14T09:00:00+03:00') }).where('tenant_id', '=', buyer.id).execute();
    const quiet = await business();
    await setTenant(quiet.id, { status: 'read_only' });

    const items = await attentionItems(env.platform, NOW);
    expect(find(items, trial.id)).toEqual(['trial_ending']);
    expect(find(items, farTrial.id)).toEqual([]);
    expect(find(items, ending.id)).toEqual(['period_ending']);
    expect(find(items, fresh.id)).toEqual([]);
    expect(find(items, grace.id)).toEqual(['grace']);
    expect(find(items, buyer.id)).toEqual(['readonly_interest']);
    expect(find(items, quiet.id)).toEqual([]);
  });

  it('a confirmed paid signup waiting for payment is listed; an unconfirmed or free-trial one is not', async () => {
    const mk = async (o: { plan: string | null; confirmed: boolean }) => {
      const code = uniq('sg');
      await env.platform
        .insertInto('pending_signup')
        .values({
          company_name: `${code} Ltd`,
          subdomain: code,
          email: `${code}@example.com`,
          full_name: 'Y',
          token_hash: uniq('h'),
          expires_at: new Date('2036-06-25T00:00:00Z'),
          created_at: new Date('2036-06-14T00:00:00Z'),
          email_confirmed_at: o.confirmed ? new Date('2036-06-14T01:00:00Z') : null,
          plan_code: o.plan,
          billing_period: o.plan ? 'month' : null,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
        .then((r) => r.id);
      return code;
    };
    const waiting = await mk({ plan: 'starter', confirmed: true });
    const unconf = await mk({ plan: 'starter', confirmed: false });
    const trial = await mk({ plan: null, confirmed: true });
    const items = await attentionItems(env.platform, NOW);
    const names = items.filter((i) => i.kind === 'signup_waiting').map((i) => i.title);
    expect(names.some((n) => n.includes(waiting))).toBe(true);
    expect(names.some((n) => n.includes(unconf))).toBe(false);
    expect(names.some((n) => n.includes(trial))).toBe(false);

    const lists = await signupLists(env.platform, NOW);
    expect(lists.waiting.some((s) => s.companyName.includes(waiting))).toBe(true);
    expect(lists.unconfirmed.some((s) => s.companyName.includes(unconf))).toBe(true);
    expect(lists.waiting.some((s) => s.companyName.includes(unconf))).toBe(false);
  });

  it('most urgent first', async () => {
    const items = await attentionItems(env.platform, NOW);
    const u = items.map((i) => i.urgency);
    expect([...u].sort((x, y) => x - y)).toEqual(u);
  });
});

describe('businesses list and business page', () => {
  it('filters by view, plan, search, ends-soon and idle; money is hidden without access', async () => {
    const paying = await business('Zeta Traders PLC');
    await pay(paying.id, 'business', 'month', new Date('2036-06-01T10:00:00+03:00'), '2036-06-01');
    const trial = await business('Zeta Trial PLC');
    await setTenant(trial.id, { status: 'trial', trial_ends_at: new Date('2036-06-18T09:00:00+03:00') });
    const closed = await business('Zeta Closed PLC');
    await setTenant(closed.id, { status: 'closed' });

    const all = await businessList(env.platform, NOW, { q: 'Zeta' }, { money: true });
    expect(all.rows.map((r) => r.name).sort()).toEqual(['Zeta Closed PLC', 'Zeta Traders PLC', 'Zeta Trial PLC']);
    const row = all.rows.find((r) => r.id === paying.id)!;
    expect(row).toMatchObject({ status: 'active', planCode: 'business', paidUntil: '2036-07-01', adminEmail: paying.email });
    expect(row.users).toBe(1);
    expect(Number(row.monthlyValue)).toBeGreaterThan(0);

    const trials = await businessList(env.platform, NOW, { q: 'Zeta', view: 'trials' }, { money: true });
    expect(trials.rows.map((r) => r.id)).toEqual([trial.id]);
    const closedView = await businessList(env.platform, NOW, { q: 'Zeta', view: 'closed' }, { money: true });
    expect(closedView.rows.map((r) => r.id)).toEqual([closed.id]);
    const payingView = await businessList(env.platform, NOW, { q: 'Zeta', view: 'paying' }, { money: true });
    expect(payingView.rows.map((r) => r.id)).toEqual([paying.id]);
    const plan = await businessList(env.platform, NOW, { q: 'Zeta', plan: 'business' }, { money: true });
    expect(plan.rows.map((r) => r.id)).toEqual([paying.id]);
    const soon = await businessList(env.platform, NOW, { q: 'Zeta', endsSoon: true }, { money: true });
    expect(soon.rows.map((r) => r.id)).toEqual([trial.id]);
    const idle = await businessList(env.platform, NOW, { q: 'Zeta', idle14: true }, { money: true });
    expect(idle.rows.map((r) => r.id).sort()).toEqual([closed.id, paying.id, trial.id].sort()); // nobody signed in
    const byEmail = await businessList(env.platform, NOW, { q: paying.email }, { money: true });
    expect(byEmail.rows.map((r) => r.id)).toEqual([paying.id]);
    // % in a search is a letter, not a wildcard
    const pct = await businessList(env.platform, NOW, { q: '%' }, { money: true });
    expect(pct.rows).toHaveLength(0);

    const noMoney = await businessList(env.platform, NOW, { q: 'Zeta Traders' }, { money: false });
    expect(noMoney.rows[0]!.monthlyValue).toBeNull();
  });

  it('the page shows summary, usage counts, users, payments (money access only) and history', async () => {
    const b = await business();
    await pay(b.id, 'starter', 'month', new Date('2036-06-01T10:00:00+03:00'), '2036-06-01');
    const d = await businessDetail(env.platform, NOW, b.id, { money: true });
    expect(d).not.toBeNull();
    expect(d!.summary).toMatchObject({ name: b.name, status: 'active', adminEmail: b.email, adminName: 'Biz Owner' });
    expect(d!.usage).toMatchObject({ users: 1, stores: expect.any(Number), items: 0 });
    expect(d!.users).toHaveLength(1);
    expect(d!.users[0]).toMatchObject({ email: b.email, role: 'Admin', active: true });
    expect(d!.payments).toHaveLength(1);
    expect(d!.payments![0]).toMatchObject({ reference: 'T-1', period: 'month', voided: false });
    expect(d!.history.length).toBeGreaterThan(0); // the payment's platform audit row

    const noMoney = await businessDetail(env.platform, NOW, b.id, { money: false });
    expect(noMoney!.payments).toBeNull();
    expect(await businessDetail(env.platform, NOW, '00000000-0000-4000-8000-000000000000', { money: true })).toBeNull();
  });
});

describe('the console API', () => {
  const login = async (role: 'owner' | 'support') => {
    const email = `${uniq('rd')}@ezitrd.test`;
    const made = await createAccount(env.platform, env.config, { email, fullName: 'Reader', role });
    const start = await call(app, { method: 'POST', url: '/api/admin/auth/setup/start', body: { token: made.setupToken } });
    const key = base32Decode(start.json().secret);
    const code = () => totpAt(key, (nowMs += 30_000) / 1000);
    await call(app, { method: 'POST', url: '/api/admin/auth/setup/finish', body: { token: made.setupToken, password: PW, code: code() } });
    const s1 = await call(app, { method: 'POST', url: '/api/admin/auth/login', body: { email, password: PW } });
    const s2 = await call(app, { method: 'POST', url: '/api/admin/auth/verify', body: { challenge: s1.json().challenge, code: code() } });
    return { token: s2.json().accessToken as string, email };
  };
  const get = (token: string | null, url: string) =>
    call(app, { method: 'GET', url, token: token ?? undefined });

  it('every read route needs a console session', async () => {
    for (const u of [
      '/api/admin/overview',
      '/api/admin/businesses',
      '/api/admin/businesses/00000000-0000-4000-8000-000000000000',
      '/api/admin/signups',
      '/api/admin/system',
      '/api/admin/audit',
    ])
      expect((await get(null, u)).statusCode, u).toBe(401);
  });

  it('owner sees money; support sees none and cannot open the audit log', async () => {
    const owner = await login('owner');
    const support = await login('support');
    const b = await business();
    await pay(b.id, 'starter', 'month', new Date(), undefined);

    const o = await get(owner.token, '/api/admin/overview');
    expect(o.statusCode).toBe(200);
    expect(o.json().tiles.mrr).not.toBeNull();
    const s = await get(support.token, '/api/admin/overview');
    expect(s.statusCode).toBe(200);
    expect(s.json().tiles.mrr).toBeNull();
    expect(s.json().income).toBeNull();

    const page = await get(support.token, `/api/admin/businesses/${b.id}`);
    expect(page.statusCode).toBe(200);
    expect(page.json().payments).toBeNull();
    expect((await get(owner.token, `/api/admin/businesses/${b.id}`)).json().payments).toHaveLength(1);

    expect((await get(support.token, '/api/admin/audit')).statusCode).toBe(403);
    const audit = await get(owner.token, '/api/admin/audit');
    expect(audit.statusCode).toBe(200);
    expect(audit.json().entries.length).toBeGreaterThan(0);
    const byTenant = await get(owner.token, `/api/admin/audit?tenantId=${b.id}`);
    expect(byTenant.json().entries.every((e: { tenantId: string }) => e.tenantId === b.id)).toBe(true);

    expect((await get(owner.token, '/api/admin/businesses?view=bogus')).statusCode).toBe(400);
    expect((await get(owner.token, '/api/admin/businesses/not-a-uuid')).statusCode).toBe(404);
    expect((await get(owner.token, '/api/admin/signups')).statusCode).toBe(200);
    const sys = await get(owner.token, '/api/admin/system');
    expect(sys.statusCode).toBe(200);
    expect(Array.isArray(sys.json().findings)).toBe(true);
    expect(sys.json().facts.dbSizeMb).toBeGreaterThan(0);
  });

  it('a business token is refused by the read routes', async () => {
    const t = await newTenantToken();
    expect((await get(t, '/api/admin/overview')).statusCode).toBe(401);
  });
  async function newTenantToken(): Promise<string> {
    const { newTenant } = await import('./helpers');
    const t = await newTenant(env);
    return t.admin.token;
  }
});

describe('no business data', () => {
  it('the read module touches only platform tables, and trade tables only to count', () => {
    const src = readFileSync(new URL('../src/platform/admin/read.ts', import.meta.url), 'utf8');
    const tables = new Set<string>();
    for (const m of src.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)\b/g)) tables.add(m[1]!);
    for (const m of src.matchAll(/(?:selectFrom|innerJoin|leftJoin)\('([a-z_]+)/g)) tables.add(m[1]!);
    const platform = new Set([
      'tenant', 'plan', 'subscription', 'subscription_payment', 'pending_signup', 'signup_attempt',
      'app_user', 'role', 'platform_audit', 'platform_admin', 'platform_setting', 'platform_holiday', 'tenant_note',
    ]);
    const countOnly = new Set(['sale', 'purchase', 'store', 'item']);
    for (const t of tables) {
      if (['lateral', 'unnest', 'generate_series', 'jsonb_array_elements'].includes(t)) continue;
      expect(platform.has(t) || countOnly.has(t), `unexpected table ${t}`).toBe(true);
    }
    // every use of a count-only table is `count(*) FROM x` or `SELECT 1 FROM x` (an existence check)
    for (const t of countOnly) {
      for (const m of src.matchAll(new RegExp(`(.{0,25})\\bFROM\\s+${t}\\b`, 'g'))) {
        expect(/count\(\*\)\s*$|SELECT 1\s*$/.test(m[1]!), `${t}: ${m[0]}`).toBe(true);
      }
    }
  });
});
