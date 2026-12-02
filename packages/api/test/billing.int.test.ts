// Platform admin console, step 2 (D-153): every payment is a row (net, VAT, total), a payment opens the next period,
// a mistaken payment is voided (never deleted), VAT is platform data switched on from a date, and a paid period that
// ends moves the business to grace (3 working days, Sunday + holiday list) and then to read-only.
// Dates for the period-end tests are in 2035 so the real-clock scheduled job in other tests never touches them.
import { sql, withTenant } from '@ezitrd/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BillingError,
  recordPayment,
  runPeriodEnd,
  voidPayment,
  type PaymentInput,
} from '../src/platform/billing';
import { createTenant } from '../src/platform/tenants';
import { activatePlan } from '../src/platform/signup';
import { startTestApp, uniq, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await startTestApp();
});
afterAll(async () => env?.close());

async function business(): Promise<{ id: string; code: string }> {
  const code = uniq('bill');
  const c = await createTenant(env.platform, env.config, {
    subdomain: code,
    companyName: `${code} PLC`,
    adminEmail: `${code}@example.com`,
    adminName: 'Owner',
  });
  return { id: c.tenantId, code };
}

const tenantRow = (id: string) =>
  env.platform
    .selectFrom('tenant')
    .select(['status', 'plan_id', 'trial_ends_at', sql<string | null>`grace_ends_at::text`.as('grace_ends_at')])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

const payments = (id: string) =>
  env.platform
    .selectFrom('subscription_payment')
    .select([
      'id',
      'subscription_id',
      sql<string>`amount::text`.as('amount'),
      sql<string>`net_amount::text`.as('net'),
      sql<string>`vat_amount::text`.as('vat'),
      sql<string>`vat_rate_pct::text`.as('rate'),
      'period',
      'reference',
      'method',
      'status',
      'recorded_by',
      'voided_at',
      'void_reason',
    ])
    .where('tenant_id', '=', id)
    .orderBy('created_at')
    .execute();

const subs = (id: string) =>
  env.platform
    .selectFrom('subscription')
    .select(['id', 'status', sql<string>`period_start::text`.as('start'), sql<string>`period_end::text`.as('end')])
    .where('tenant_id', '=', id)
    .orderBy('period_start')
    .execute();

const pay = (tenantId: string, over: Partial<PaymentInput> = {}) =>
  recordPayment(env.platform, { tenantId, plan: 'starter', period: 'month', ...over });

async function planPrice(code: string, period: 'month' | 'year'): Promise<string> {
  const p = await env.platform
    .selectFrom('plan')
    .select([sql<string>`price_monthly::text`.as('m'), sql<string>`price_yearly::text`.as('y')])
    .where('code', '=', code)
    .executeTakeFirstOrThrow();
  return period === 'year' ? p.y : p.m;
}

async function setVat(on: boolean, from = '2026-12-01', rate = '15') {
  await env.platform
    .updateTable('platform_setting')
    .set(
      on
        ? { vat_registered: true, vat_number: '0012345678', vat_from: from, vat_rate_pct: rate }
        : { vat_registered: false, vat_number: null, vat_from: null, vat_rate_pct: '15' },
    )
    .execute();
}

beforeEach(async () => {
  await setVat(false);
  await env.platform.deleteFrom('platform_holiday').execute();
  await env.platform.updateTable('platform_setting').set({ rest_day: 0, grace_working_days: 3 }).execute();
});

const at = (iso: string) => new Date(`${iso}+03:00`); // Addis Ababa wall-clock time

describe('recording a payment', () => {
  it('VAT off: one payment row with net = total, a period, the business becomes active; both audit logs', async () => {
    const b = await business();
    const price = await planPrice('starter', 'month');
    const r = await pay(b.id, { from: '2035-01-01', reference: 'CBE-123', adminId: null });
    expect(r.periodStart).toBe('2035-01-01');
    expect(r.periodEnd).toBe('2035-02-01');
    expect(r.net).toBe(price);
    expect(r.vat).toBe('0.00');
    expect(r.total).toBe(price);

    const [p] = await payments(b.id);
    expect(p).toMatchObject({
      amount: price,
      net: price,
      vat: '0.00',
      rate: '0.00',
      period: 'month',
      reference: 'CBE-123',
      method: 'manual',
      status: 'paid',
      voided_at: null,
    });
    expect(await tenantRow(b.id)).toMatchObject({ status: 'active', trial_ends_at: null, grace_ends_at: null });
    expect((await subs(b.id)).map((s) => s.status)).toEqual(['active']);

    const bizLog = await env.platform
      .selectFrom('audit_log')
      .select('action')
      .where('tenant_id', '=', b.id)
      .where('action', '=', 'payment.record')
      .execute();
    expect(bizLog).toHaveLength(1);
    const platLog = await env.platform
      .selectFrom('platform_audit')
      .select(['action', 'target_tenant_id'])
      .where('target_tenant_id', '=', b.id)
      .execute();
    expect(platLog.map((a) => a.action)).toEqual(['payment.record']);
  });

  it('a recording that is refused leaves nothing behind (one transaction)', async () => {
    const b = await business();
    await expect(pay(b.id, { amount: '0' })).rejects.toThrow(BillingError);
    await expect(pay(b.id, { amount: '12.345' })).rejects.toThrow(BillingError);
    expect(await payments(b.id)).toHaveLength(0);
    expect(await subs(b.id)).toHaveLength(0);
    expect((await tenantRow(b.id)).status).toBe('trial');
    await expect(pay('00000000-0000-0000-0000-000000000000')).rejects.toThrow(/not found/i);
  });

  it('a closed business cannot be activated by a payment', async () => {
    const b = await business();
    await env.platform.updateTable('tenant').set({ status: 'closed' }).where('id', '=', b.id).execute();
    await expect(pay(b.id)).rejects.toThrow(/closed/i);
  });

  it('VAT on: added from its date only, rate stored on the row, rounded half-up; net can be overridden', async () => {
    await setVat(true, '2026-12-01', '15');
    const b = await business();
    const before = await pay(b.id, { amount: '1000', now: at('2026-11-30T10:00') });
    expect(before).toMatchObject({ net: '1000.00', vat: '0.00', total: '1000.00' });
    const after = await pay(b.id, { amount: '333.33', now: at('2026-12-02T10:00') });
    expect(after).toMatchObject({ net: '333.33', vat: '50.00', total: '383.33' }); // 49.9995 -> 50.00
    const rows = await payments(b.id);
    expect(rows.map((r) => [r.net, r.vat, r.rate, r.amount])).toEqual([
      ['1000.00', '0.00', '0.00', '1000.00'],
      ['333.33', '50.00', '15.00', '383.33'],
    ]);
    // Changing the rate later never touches what is recorded.
    await setVat(true, '2026-12-01', '17');
    expect((await payments(b.id))[1]!.rate).toBe('15.00');
  });

  it('a renewal bought early starts when the current period ends', async () => {
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    const r = await pay(b.id, { now: at('2035-01-10T10:00') });
    expect(r.periodStart).toBe('2035-02-01');
    expect(r.periodEnd).toBe('2035-03-01');
    expect((await subs(b.id)).map((s) => s.status)).toEqual(['active', 'active']);
  });

  it('billing:activate (activatePlan) now records the payment row too', async () => {
    const b = await business();
    const a = await activatePlan(
      env.platform,
      env.config,
      { workspace: b.code, plan: 'business', period: 'year', from: '2035-01-01' },
      { mails: [] },
    );
    expect(a.periodEnd).toBe('2036-01-01');
    const [p] = await payments(b.id);
    expect(p).toMatchObject({ period: 'year', method: 'manual', status: 'paid' });
    expect(p!.amount).toBe(await planPrice('business', 'year'));
  });
});

describe('voiding a payment', () => {
  it('marks it voided with the reason, cancels its period, never deletes; a second void is refused', async () => {
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    const [p] = await payments(b.id);
    await expect(voidPayment(env.platform, { paymentId: p!.id, reason: '  ' })).rejects.toThrow(BillingError);
    await voidPayment(env.platform, { paymentId: p!.id, reason: 'Entered for the wrong business' });
    const [v] = await payments(b.id);
    expect(v!.voided_at).not.toBeNull();
    expect(v!.void_reason).toBe('Entered for the wrong business');
    expect((await subs(b.id)).map((s) => s.status)).toEqual(['cancelled']);
    await expect(voidPayment(env.platform, { paymentId: p!.id, reason: 'again' })).rejects.toThrow(/already/i);
    // History is never deleted.
    await expect(env.platform.deleteFrom('subscription_payment').execute()).rejects.toThrow(/permission denied/);
    const actions = (
      await env.platform
        .selectFrom('platform_audit')
        .select('action')
        .where('target_tenant_id', '=', b.id)
        .execute()
    ).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['payment.record', 'payment.void']));
  });

  it('with nothing else paid for, the next period-end run starts grace for that business', async () => {
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    const [p] = await payments(b.id);
    await voidPayment(env.platform, { paymentId: p!.id, reason: 'Cheque bounced' });
    await runPeriodEnd(env.platform, at('2035-01-10T08:00'));
    expect((await tenantRow(b.id)).status).toBe('grace');
  });
});

describe('period end, grace and read-only (3 working days)', () => {
  it('Thu 1 Feb 2035: grace for Thu, Fri, Sat; still writable on the last day; read-only the day after', async () => {
    const b = await business();
    await pay(b.id, { from: '2035-01-01' }); // paid through 31 Jan, first unpaid day Thu 1 Feb
    await runPeriodEnd(env.platform, at('2035-01-31T23:00'));
    expect((await tenantRow(b.id)).status).toBe('active'); // the last paid day is still paid

    const first = await runPeriodEnd(env.platform, at('2035-02-01T07:00'));
    expect(first.graceStarted).toBeGreaterThanOrEqual(1);
    expect(await tenantRow(b.id)).toMatchObject({ status: 'grace', grace_ends_at: '2035-02-03' });
    expect((await subs(b.id)).map((s) => s.status)).toEqual(['expired']);

    await runPeriodEnd(env.platform, at('2035-02-03T20:00'));
    expect((await tenantRow(b.id)).status).toBe('grace');
    const last = await runPeriodEnd(env.platform, at('2035-02-04T07:00'));
    expect(last.readOnly).toBeGreaterThanOrEqual(1);
    expect((await tenantRow(b.id)).status).toBe('read_only');

    const log = await env.platform
      .selectFrom('audit_log')
      .select('action')
      .where('tenant_id', '=', b.id)
      .where('action', 'in', ['tenant.grace_started', 'tenant.read_only_after_grace'])
      .orderBy('occurred_at')
      .execute();
    expect(log.map((l) => l.action)).toEqual(['tenant.grace_started', 'tenant.read_only_after_grace']);
    const plat = await env.platform
      .selectFrom('platform_audit')
      .select('action')
      .where('target_tenant_id', '=', b.id)
      .where('action', 'in', ['tenant.grace_started', 'tenant.read_only_after_grace'])
      .execute();
    expect(plat).toHaveLength(2);
  });

  it('a public holiday and the Sunday rest day are not counted', async () => {
    await env.platform.insertInto('platform_holiday').values({ day: '2035-02-02', name: 'Test holiday' }).execute();
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    await runPeriodEnd(env.platform, at('2035-02-01T07:00'));
    expect((await tenantRow(b.id)).grace_ends_at).toBe('2035-02-05'); // Thu, Sat, Mon

    const c = await business();
    await env.platform.deleteFrom('platform_holiday').execute();
    await pay(c.id, { from: '2035-01-03' }); // first unpaid day Sat 3 Feb: Sat, Mon, Tue
    await runPeriodEnd(env.platform, at('2035-02-03T07:00'));
    expect((await tenantRow(c.id)).grace_ends_at).toBe('2035-02-06');
  });

  it('paying during grace makes the business active again and clears the grace date', async () => {
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    await runPeriodEnd(env.platform, at('2035-02-01T07:00'));
    expect((await tenantRow(b.id)).status).toBe('grace');
    const r = await pay(b.id, { now: at('2035-02-02T09:00') });
    expect(r.periodStart).toBe('2035-02-02'); // the old period is over: the new one starts on the payment day
    expect(await tenantRow(b.id)).toMatchObject({ status: 'active', grace_ends_at: null });
    await runPeriodEnd(env.platform, at('2035-02-04T07:00'));
    expect((await tenantRow(b.id)).status).toBe('active');
  });

  it('paying while read-only after grace also reopens the business', async () => {
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    await runPeriodEnd(env.platform, at('2035-02-01T07:00'));
    await runPeriodEnd(env.platform, at('2035-02-10T07:00'));
    expect((await tenantRow(b.id)).status).toBe('read_only');
    await pay(b.id, { now: at('2035-02-10T09:00') });
    expect((await tenantRow(b.id)).status).toBe('active');
  });

  it('never touches businesses that never paid, trials, read-only or closed ones, or paid-up ones', async () => {
    const hand = await business(); // hand-made: status trial, no subscription
    const manualActive = await business();
    await env.platform.updateTable('tenant').set({ status: 'active' }).where('id', '=', manualActive.id).execute();
    const closed = await business();
    await pay(closed.id, { from: '2035-01-01' });
    await env.platform.updateTable('tenant').set({ status: 'closed' }).where('id', '=', closed.id).execute();
    const paidUp = await business();
    await pay(paidUp.id, { from: '2035-01-01', period: 'year' });
    await runPeriodEnd(env.platform, at('2035-06-01T07:00'));
    expect((await tenantRow(hand.id)).status).toBe('trial');
    expect((await tenantRow(manualActive.id)).status).toBe('active'); // active without any subscription: left alone
    expect((await tenantRow(closed.id)).status).toBe('closed');
    expect((await tenantRow(paidUp.id)).status).toBe('active');
  });

  it('is repeatable: running twice the same day changes nothing the second time', async () => {
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    await runPeriodEnd(env.platform, at('2035-02-01T07:00'));
    const again = await runPeriodEnd(env.platform, at('2035-02-01T12:00'));
    expect(again).toMatchObject({ graceStarted: 0, readOnly: 0 });
    const n = await env.platform
      .selectFrom('audit_log')
      .select('id')
      .where('tenant_id', '=', b.id)
      .where('action', '=', 'tenant.grace_started')
      .execute();
    expect(n).toHaveLength(1);
  });

  it('0 grace days: read-only on the first unpaid day', async () => {
    await env.platform.updateTable('platform_setting').set({ grace_working_days: 0 }).execute();
    const b = await business();
    await pay(b.id, { from: '2035-01-01' });
    await runPeriodEnd(env.platform, at('2035-02-01T07:00'));
    expect((await tenantRow(b.id)).status).toBe('read_only');
  });
});

describe('who can touch the billing tables', () => {
  it('the app role (a business request) has no access to payments settings or holidays', async () => {
    const b = await business();
    for (const table of ['platform_setting', 'platform_holiday']) {
      await expect(
        withTenant(env.db, b.id, (trx) => sql.raw(`SELECT 1 FROM ${table} LIMIT 1`).execute(trx)),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(
      withTenant(env.db, b.id, (trx) =>
        sql.raw(`UPDATE subscription_payment SET note = 'x'`).execute(trx),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
