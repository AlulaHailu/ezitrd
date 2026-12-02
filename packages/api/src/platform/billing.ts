// Platform billing (D-153 step 2). Every payment the owner confirms is a row (net, VAT, total), opens a paid period
// and makes the business active, in ONE transaction with both audit logs. A mistaken payment is voided, never deleted.
// When a paid period ends, `runPeriodEnd` (scheduled, Addis Ababa dates) gives the business a grace of N working days
// (Sunday rest day + the owner's holiday list, platform_setting / platform_holiday) and then makes it read-only.
// Platform pool only: nothing here is reachable from a business request.
import { sql, withPlatform, type PlatformDb, type PlatformTx } from '@ezitrd/db';
import { dec, money, round2 } from '@ezitrd/shared';
import { writePlatformAudit } from './admin/accounts';
import { nthWorkingDay } from './working-days';

export class BillingError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface PaymentInput {
  tenantId: string;
  plan: string; // plan code: 'starter' | 'business'
  period: 'month' | 'year';
  /** First day of the paid period (YYYY-MM-DD). Default: when the current paid period ends, else today. */
  from?: string;
  /** Net amount in ETB (decimal string). Default: the plan's price for the period. */
  amount?: string;
  method?: 'manual' | 'gateway';
  reference?: string | null;
  note?: string | null;
  adminId?: string | null;
  adminEmail?: string | null;
  ip?: string | null;
  /** Written into both audit rows ('console', 'billing:activate' …). */
  via?: string;
  /** For tests; default the real time. */
  now?: Date;
}

export interface PaymentResult {
  paymentId: string;
  subscriptionId: string;
  periodStart: string;
  periodEnd: string;
  net: string;
  vat: string;
  total: string;
  vatRatePct: string;
}

/** Calendar date in Addis Ababa (UTC+3, no daylight saving) as YYYY-MM-DD. */
export function addisDate(now: Date): string {
  return new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The payment inside a transaction the caller already holds (activatePlan creates the business in the same one). */
export async function recordPaymentInTx(trx: PlatformTx, input: PaymentInput): Promise<PaymentResult> {
  const now = input.now ?? new Date();
  const today = addisDate(now);
  if (input.from && !DATE_RE.test(input.from)) throw new BillingError(400, 'The start date must be YYYY-MM-DD.');
  if (input.amount !== undefined && !/^\d{1,16}(\.\d{1,2})?$/.test(input.amount))
    throw new BillingError(400, 'The amount must be a number with at most 2 decimals.');
  if (input.amount !== undefined && dec(input.amount).lte(0))
    throw new BillingError(400, 'The amount must be more than zero.');

  const tenant = await trx
    .selectFrom('tenant')
    .select(['id', 'status'])
    .where('id', '=', input.tenantId)
    .forUpdate()
    .executeTakeFirst();
  if (!tenant) throw new BillingError(404, 'Business not found.');
  if (tenant.status === 'closed') throw new BillingError(409, 'This business is closed. Reopen it first.');

  const plan = await trx
    .selectFrom('plan')
    .select(['id', 'price_monthly', 'price_yearly'])
    .where('code', '=', input.plan)
    .executeTakeFirst();
  if (!plan) throw new BillingError(404, `Unknown plan "${input.plan}".`);
  const price = String(input.period === 'year' ? plan.price_yearly : plan.price_monthly);
  const net = money(input.amount ?? price);
  if (dec(net).lte(0)) throw new BillingError(400, 'The plan has no price for this period. Enter the amount.');

  // VAT: platform data, applied from its date only (paid date, Addis Ababa). Rate kept on the row.
  const s = await trx
    .selectFrom('platform_setting')
    .select([
      'vat_registered',
      sql<string | null>`vat_from::text`.as('vat_from'),
      sql<string>`vat_rate_pct::text`.as('rate'),
    ])
    .executeTakeFirstOrThrow();
  const vatOn = s.vat_registered && s.vat_from !== null && s.vat_from <= today;
  const ratePct = vatOn ? money(s.rate) : '0.00';
  const vat = vatOn ? money(round2(dec(net).times(s.rate).div(100))) : '0.00';
  const total = money(dec(net).plus(vat));

  const prev = await sql<{ e: string | null }>`
    SELECT max(period_end)::text AS e FROM subscription
    WHERE tenant_id = ${input.tenantId} AND status = 'active'`.execute(trx);
  const prevEnd = prev.rows[0]?.e ?? null;
  const from = input.from ?? (prevEnd && prevEnd > today ? prevEnd : today);

  const sub = await trx
    .insertInto('subscription')
    .values({
      tenant_id: input.tenantId,
      plan_id: plan.id,
      period_start: from,
      period_end: sql<string>`(${from}::date + ${input.period === 'year' ? '1 year' : '1 month'}::interval)::date`,
      status: 'active',
    })
    .returning(['id', sql<string>`period_end::text`.as('period_end')])
    .executeTakeFirstOrThrow();
  const pay = await trx
    .insertInto('subscription_payment')
    .values({
      tenant_id: input.tenantId,
      subscription_id: sub.id,
      amount: total,
      net_amount: net,
      vat_amount: vat,
      vat_rate_pct: ratePct,
      method: input.method ?? 'manual',
      status: 'paid',
      paid_at: now,
      period: input.period,
      reference: input.reference?.trim() || null,
      note: input.note?.trim() || null,
      recorded_by: input.adminId ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  await trx
    .updateTable('tenant')
    .set({ status: 'active', plan_id: plan.id, trial_ends_at: null, grace_ends_at: null })
    .where('id', '=', input.tenantId)
    .execute();

  const detail = {
    plan: input.plan,
    period: input.period,
    net,
    vat,
    total,
    period_start: from,
    period_end: sub.period_end,
    reference: input.reference ?? null,
    via: input.via ?? 'console',
  };
  await trx
    .insertInto('audit_log')
    .values({
      tenant_id: input.tenantId,
      actor_user_id: null,
      action: 'payment.record',
      entity_type: 'subscription_payment',
      entity_id: pay.id,
      before_data: JSON.stringify({ status: tenant.status }),
      after_data: JSON.stringify({ status: 'active', ...detail }),
    })
    .execute();
  await writePlatformAudit(trx, {
    adminId: input.adminId ?? null,
    email: input.adminEmail ?? null,
    action: 'payment.record',
    tenantId: input.tenantId,
    entityType: 'subscription_payment',
    entityId: pay.id,
    before: { status: tenant.status },
    after: { status: 'active', ...detail },
    ip: input.ip ?? null,
  });
  return {
    paymentId: pay.id,
    subscriptionId: sub.id,
    periodStart: from,
    periodEnd: sub.period_end,
    net,
    vat,
    total,
    vatRatePct: ratePct,
  };
}

export function recordPayment(db: PlatformDb, input: PaymentInput): Promise<PaymentResult> {
  return withPlatform(db, (trx) => recordPaymentInTx(trx, input));
}

export interface VoidInput {
  paymentId: string;
  reason: string;
  adminId?: string | null;
  adminEmail?: string | null;
  ip?: string | null;
  now?: Date;
}

/**
 * A payment recorded by mistake. The row stays (voided_at, who, why); its paid period is cancelled. The business's
 * status is NOT changed here: if nothing else covers today, the next period-end run starts its grace.
 */
export async function voidPayment(db: PlatformDb, input: VoidInput): Promise<void> {
  const reason = input.reason.trim();
  if (!reason) throw new BillingError(400, 'A reason is required.');
  await withPlatform(db, async (trx) => {
    const p = await trx
      .selectFrom('subscription_payment')
      .select(['id', 'tenant_id', 'subscription_id', 'voided_at', sql<string>`amount::text`.as('amount')])
      .where('id', '=', input.paymentId)
      .forUpdate()
      .executeTakeFirst();
    if (!p) throw new BillingError(404, 'Payment not found.');
    if (p.voided_at) throw new BillingError(409, 'This payment is already voided.');
    await trx
      .updateTable('subscription_payment')
      .set({
        voided_at: input.now ?? new Date(),
        voided_by: input.adminId ?? null,
        void_reason: reason,
      })
      .where('id', '=', p.id)
      .execute();
    await trx
      .updateTable('subscription')
      .set({ status: 'cancelled' })
      .where('tenant_id', '=', p.tenant_id)
      .where('id', '=', p.subscription_id)
      .execute();
    const after = { voided: true, reason, amount: p.amount };
    await trx
      .insertInto('audit_log')
      .values({
        tenant_id: p.tenant_id,
        actor_user_id: null,
        action: 'payment.void',
        entity_type: 'subscription_payment',
        entity_id: p.id,
        before_data: JSON.stringify({ voided: false }),
        after_data: JSON.stringify(after),
      })
      .execute();
    await writePlatformAudit(trx, {
      adminId: input.adminId ?? null,
      email: input.adminEmail ?? null,
      action: 'payment.void',
      tenantId: p.tenant_id,
      entityType: 'subscription_payment',
      entityId: p.id,
      before: { voided: false },
      after,
      ip: input.ip ?? null,
    });
  });
}

export interface PeriodEndSummary {
  expired: number;
  graceStarted: number;
  readOnly: number;
}

/**
 * Scheduled (D-140 job runner), on Addis Ababa dates:
 *  1. active periods that ended -> 'expired';
 *  2. an active business that has paid before and is covered by no active period -> grace, for N working days counted
 *     from the first unpaid day (Sunday and listed holidays do not count);
 *  3. grace past its last day -> read-only (records kept; payment, export and sign-in still work).
 * Businesses that never paid (hand-made, trials) are left alone: trials end in `expireTrials`.
 */
export async function runPeriodEnd(db: PlatformDb, now: Date = new Date()): Promise<PeriodEndSummary> {
  const today = addisDate(now);
  return withPlatform(db, async (trx) => {
    const s = await trx
      .selectFrom('platform_setting')
      .select(['rest_day', 'grace_working_days'])
      .executeTakeFirstOrThrow();
    const holidays = new Set(
      (await sql<{ d: string }>`SELECT day::text AS d FROM platform_holiday`.execute(trx)).rows.map((r) => r.d),
    );

    const expired = await sql`
      UPDATE subscription SET status = 'expired' WHERE status = 'active' AND period_end <= ${today}::date`.execute(
      trx,
    );

    const uncovered = await sql<{ id: string; last_end: string | null }>`
      SELECT t.id,
             (SELECT max(s.period_end)::text FROM subscription s
               WHERE s.tenant_id = t.id AND s.status = 'expired') AS last_end
      FROM tenant t
      WHERE t.status = 'active'
        AND EXISTS (SELECT 1 FROM subscription s WHERE s.tenant_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM subscription s
                         WHERE s.tenant_id = t.id AND s.status = 'active' AND s.period_end > ${today}::date)
      ORDER BY t.id
      FOR UPDATE OF t`.execute(trx);
    for (const t of uncovered.rows) {
      const start = t.last_end && t.last_end < today ? t.last_end : today;
      const ends = nthWorkingDay(start, s.grace_working_days, s.rest_day, holidays);
      await trx
        .updateTable('tenant')
        .set({ status: 'grace', grace_ends_at: ends })
        .where('id', '=', t.id)
        .execute();
      await auditStatus(trx, t.id, 'tenant.grace_started', 'active', 'grace', { period_ended: start, grace_ends_at: ends });
    }

    const over = await sql<{ id: string; grace_ends_at: string }>`
      SELECT id, grace_ends_at::text AS grace_ends_at FROM tenant
      WHERE status = 'grace' AND grace_ends_at IS NOT NULL AND grace_ends_at < ${today}::date
      ORDER BY id FOR UPDATE`.execute(trx);
    for (const t of over.rows) {
      await trx.updateTable('tenant').set({ status: 'read_only' }).where('id', '=', t.id).execute();
      await auditStatus(trx, t.id, 'tenant.read_only_after_grace', 'grace', 'read_only', {
        grace_ended: t.grace_ends_at,
      });
    }
    return {
      expired: Number(expired.numAffectedRows ?? 0),
      graceStarted: uncovered.rows.length,
      readOnly: over.rows.length,
    };
  });
}

async function auditStatus(
  trx: PlatformTx,
  tenantId: string,
  action: string,
  from: string,
  to: string,
  extra: Record<string, unknown>,
): Promise<void> {
  await trx
    .insertInto('audit_log')
    .values({
      tenant_id: tenantId,
      actor_user_id: null,
      action,
      entity_type: 'tenant',
      entity_id: tenantId,
      before_data: JSON.stringify({ status: from }),
      after_data: JSON.stringify({ status: to, ...extra }),
    })
    .execute();
  await writePlatformAudit(trx, {
    action,
    tenantId,
    entityType: 'tenant',
    entityId: tenantId,
    before: { status: from },
    after: { status: to, ...extra },
  });
}
