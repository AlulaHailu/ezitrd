// Platform admin console step 5 (D-153, docs/plans/platform-admin.md §3.5-3.8): Income, Plans, platform settings
// (VAT, rest day, grace, holidays) and staff management. Owner role only (the handler checks); platform pool only.
// Money is added up from payment rows (paid, not voided), never inferred. Month = Addis Ababa calendar month.
import { sql, withPlatform, type PlatformDb } from '@ezitrd/db';
import { dec, money } from '@ezitrd/shared';
import type { Config } from '../../config';
import { writePlatformAudit, createAccount, type StaffRole } from './accounts';
import { addisDate } from '../billing';

export class MoneyError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Actor {
  adminId: string;
  email: string;
  ip: string | null;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PAID_MONTH = sql`to_char(coalesce(p.paid_at, p.created_at) AT TIME ZONE 'Africa/Addis_Ababa', 'YYYY-MM')`;

function last12(today: string): string[] {
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`);
    if (--m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}
/** Last day of a month, or today for the running month: the day the month's recurring income is measured on. */
function measureDay(month: string, today: string): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return end > today ? today : end;
}

// ---------------------------------------------------------------------------------------------------------------
// Income
// ---------------------------------------------------------------------------------------------------------------
export interface PaymentRow {
  id: string;
  tenantId: string;
  business: string;
  plan: string;
  period: string | null;
  paidAt: string;
  net: string;
  vat: string;
  total: string;
  method: string;
  reference: string | null;
  recordedBy: string | null;
  voided: boolean;
  voidReason: string | null;
}

async function paymentRows(db: PlatformDb, month: string): Promise<PaymentRow[]> {
  const r = await sql<{
    id: string;
    tenant_id: string;
    company_name: string;
    plan: string | null;
    period: string | null;
    paid: string;
    net: string;
    vat: string;
    total: string;
    method: string;
    reference: string | null;
    by: string | null;
    voided_at: string | null;
    void_reason: string | null;
  }>`
    SELECT p.id, p.tenant_id, t.company_name, pl.code AS plan, p.period,
           coalesce(p.paid_at, p.created_at)::text AS paid,
           p.net_amount::text AS net, p.vat_amount::text AS vat, p.amount::text AS total, p.method, p.reference,
           a.email AS by, p.voided_at::text, p.void_reason
    FROM subscription_payment p
    JOIN tenant t ON t.id = p.tenant_id
    LEFT JOIN subscription s ON s.tenant_id = p.tenant_id AND s.id = p.subscription_id
    LEFT JOIN plan pl ON pl.id = s.plan_id
    LEFT JOIN platform_admin a ON a.id = p.recorded_by
    WHERE p.status = 'paid' AND ${PAID_MONTH} = ${month}
    ORDER BY coalesce(p.paid_at, p.created_at), p.id`.execute(db);
  return r.rows.map((x) => ({
    id: x.id,
    tenantId: x.tenant_id,
    business: x.company_name,
    plan: x.plan ?? '',
    period: x.period,
    paidAt: x.paid,
    net: x.net,
    vat: x.vat,
    total: x.total,
    method: x.method,
    reference: x.reference,
    recordedBy: x.by,
    voided: x.voided_at !== null,
    voidReason: x.void_reason,
  }));
}

export interface IncomeReport {
  month: string;
  vatRegistered: boolean;
  months: { month: string; net: string; vat: string; total: string; mrr: string }[];
  byPlan: { plan: string; period: string; payments: number; net: string }[];
  payments: PaymentRow[];
  totals: { net: string; vat: string; total: string };
  overdue: {
    tenantId: string;
    business: string;
    status: string;
    plan: string;
    period: string;
    owes: string;
    since: string;
  }[];
  vatWatch: { threshold: string | null; collected12m: string; percent: number | null; warn: boolean };
}

export async function incomeReport(db: PlatformDb, now: Date, month?: string): Promise<IncomeReport> {
  const today = addisDate(now);
  const months = last12(today);
  const chosen = month ?? months[11]!;
  if (!MONTH_RE.test(chosen)) throw new MoneyError(400, 'The month must be YYYY-MM.');

  const sums = await sql<{ month: string; net: string; vat: string; total: string }>`
    SELECT ${PAID_MONTH} AS month, sum(p.net_amount)::text AS net, sum(p.vat_amount)::text AS vat, sum(p.amount)::text AS total
    FROM subscription_payment p
    WHERE p.status = 'paid' AND p.voided_at IS NULL AND ${PAID_MONTH} >= ${months[0]!}
    GROUP BY 1`.execute(db);
  const by = new Map(sums.rows.map((x) => [x.month, x]));

  const outMonths: IncomeReport['months'] = [];
  for (const m of months) {
    const day = measureDay(m, today);
    const mrr = await sql<{ v: string }>`
      SELECT coalesce(sum(CASE p.period WHEN 'year' THEN round(p.net_amount / 12, 2) ELSE p.net_amount END), 0)::text AS v
      FROM subscription_payment p
      JOIN subscription s ON s.tenant_id = p.tenant_id AND s.id = p.subscription_id
      WHERE p.status = 'paid' AND p.voided_at IS NULL AND p.period IS NOT NULL
        AND s.period_start <= ${day}::date AND s.period_end > ${day}::date`.execute(db);
    const s = by.get(m);
    outMonths.push({
      month: m,
      net: s?.net ?? '0.00',
      vat: s?.vat ?? '0.00',
      total: s?.total ?? '0.00',
      mrr: money(mrr.rows[0]!.v),
    });
  }

  const payments = await paymentRows(db, chosen);
  const live = payments.filter((p) => !p.voided);
  const sum = (k: 'net' | 'vat' | 'total') => money(live.reduce((a, p) => a.plus(p[k]), dec('0')));

  const plan = await sql<{ plan: string; period: string; n: string; net: string }>`
    SELECT coalesce(pl.code, '?') AS plan, coalesce(p.period, '?') AS period, count(*)::text AS n, sum(p.net_amount)::text AS net
    FROM subscription_payment p
    LEFT JOIN subscription s ON s.tenant_id = p.tenant_id AND s.id = p.subscription_id
    LEFT JOIN plan pl ON pl.id = s.plan_id
    WHERE p.status = 'paid' AND p.voided_at IS NULL AND ${PAID_MONTH} >= ${months[0]!}
    GROUP BY 1, 2 ORDER BY 1, 2`.execute(db);

  // Overdue: grace / read-only businesses that have paid before; what they would owe = the plan price for their last period.
  const od = await sql<{
    id: string;
    company_name: string;
    status: string;
    plan: string;
    period: string;
    owes: string;
    since: string;
  }>`
    SELECT t.id, t.company_name, t.status, l.plan, l.period,
           CASE l.period WHEN 'year' THEN l.price_yearly ELSE l.price_monthly END::text AS owes,
           l.period_end::text AS since
    FROM tenant t
    JOIN LATERAL (SELECT pl.code AS plan, p.period, pl.price_monthly, pl.price_yearly, s.period_end
                    FROM subscription_payment p
                    JOIN subscription s ON s.tenant_id = p.tenant_id AND s.id = p.subscription_id
                    JOIN plan pl ON pl.id = s.plan_id
                   WHERE p.tenant_id = t.id AND p.status = 'paid' AND p.voided_at IS NULL AND p.period IS NOT NULL
                   ORDER BY s.period_end DESC LIMIT 1) l ON true
    WHERE t.status IN ('grace', 'read_only')
    ORDER BY l.period_end, t.company_name`.execute(db);

  const set = await sql<{ registered: boolean; threshold: string | null }>`
    SELECT vat_registered AS registered, vat_threshold::text AS threshold FROM platform_setting`.execute(db);
  const collected12 = money(outMonths.reduce((a, m) => a.plus(m.net), dec('0')));
  const threshold = set.rows[0]?.threshold ?? null;
  const percent = threshold ? Math.floor(dec(collected12).div(threshold).times(100).toNumber()) : null;

  return {
    month: chosen,
    vatRegistered: set.rows[0]?.registered ?? false,
    months: outMonths,
    byPlan: plan.rows.map((x) => ({ plan: x.plan, period: x.period, payments: Number(x.n), net: x.net })),
    payments,
    totals: { net: sum('net'), vat: sum('vat'), total: sum('total') },
    overdue: od.rows.map((x) => ({
      tenantId: x.id,
      business: x.company_name,
      status: x.status,
      plan: x.plan,
      period: x.period,
      owes: x.owes,
      since: x.since,
    })),
    vatWatch: { threshold, collected12m: collected12, percent, warn: percent !== null && percent >= 80 },
  };
}

const csvCell = (v: string | null) => {
  let s = v ?? '';
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheets run text that starts like a formula
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** The month's payments for the accountant: voided rows are listed, marked, and not part of the totals line. */
export async function paymentsCsv(db: PlatformDb, now: Date, month?: string) {
  const r = await incomeReport(db, now, month);
  const head = [
    'Date',
    'Business',
    'Plan',
    'Period',
    'Net',
    'VAT',
    'Total',
    'Method',
    'Reference',
    'Recorded by',
    'Status',
  ];
  const lines = [head.join(',')];
  for (const p of r.payments)
    lines.push(
      [
        p.paidAt.slice(0, 10),
        p.business,
        p.plan,
        p.period ?? '',
        p.net,
        p.vat,
        p.total,
        p.method,
        p.reference,
        p.recordedBy,
        p.voided ? `voided: ${p.voidReason ?? ''}` : 'paid',
      ]
        .map((x) => csvCell(x === null ? null : String(x)))
        .join(','),
    );
  lines.push(
    ['', 'Total (not voided)', '', '', r.totals.net, r.totals.vat, r.totals.total, '', '', '', ''].join(','),
  );
  return { filename: `ezitrd-payments-${r.month}.csv`, csv: `\uFEFF${lines.join('\r\n')}\r\n` };
}

// ---------------------------------------------------------------------------------------------------------------
// Platform settings and holidays
// ---------------------------------------------------------------------------------------------------------------
export interface PlatformSettings {
  vatRegistered: boolean;
  vatNumber: string | null;
  vatFrom: string | null;
  vatRatePct: string;
  vatThreshold: string | null;
  restDay: number;
  graceWorkingDays: number;
  holidays: { day: string; name: string }[];
}

export async function getSettings(db: PlatformDb): Promise<PlatformSettings> {
  const s = await sql<{
    vat_registered: boolean;
    vat_number: string | null;
    vat_from: string | null;
    rate: string;
    threshold: string | null;
    rest_day: number;
    grace: number;
  }>`SELECT vat_registered, vat_number, vat_from::text, vat_rate_pct::text AS rate, vat_threshold::text AS threshold,
            rest_day, grace_working_days AS grace FROM platform_setting`.execute(db);
  const h = await sql<{
    day: string;
    name: string;
  }>`SELECT day::text, name FROM platform_holiday ORDER BY day`.execute(db);
  const r = s.rows[0]!;
  return {
    vatRegistered: r.vat_registered,
    vatNumber: r.vat_number,
    vatFrom: r.vat_from,
    vatRatePct: r.rate,
    vatThreshold: r.threshold,
    restDay: r.rest_day,
    graceWorkingDays: r.grace,
    holidays: h.rows,
  };
}

export interface SettingsInput {
  vatRegistered: boolean;
  vatNumber?: string | null;
  vatFrom?: string | null;
  vatRatePct: string;
  vatThreshold?: string | null;
  restDay: number;
  graceWorkingDays: number;
}

export async function saveSettings(db: PlatformDb, who: Actor, i: SettingsInput): Promise<PlatformSettings> {
  const number = i.vatNumber?.trim() || null;
  const from = i.vatFrom || null;
  if (i.vatRegistered && (!number || !from))
    throw new MoneyError(422, 'VAT registered needs the VAT number and the date it applies from.');
  if (from && !DATE_RE.test(from)) throw new MoneyError(422, 'The VAT date must be YYYY-MM-DD.');
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(i.vatRatePct) || dec(i.vatRatePct).gte(100))
    throw new MoneyError(422, 'The VAT rate must be a percentage below 100.');
  const threshold = i.vatThreshold?.trim() ? i.vatThreshold.trim() : null;
  if (threshold !== null && (!/^\d{1,16}(\.\d{1,2})?$/.test(threshold) || dec(threshold).lte(0)))
    throw new MoneyError(422, 'The VAT threshold must be an amount above zero, or empty.');
  if (!Number.isInteger(i.restDay) || i.restDay < 0 || i.restDay > 6)
    throw new MoneyError(422, 'The rest day must be 0 (Sunday) to 6 (Saturday).');
  if (!Number.isInteger(i.graceWorkingDays) || i.graceWorkingDays < 0 || i.graceWorkingDays > 30)
    throw new MoneyError(422, 'The grace must be 0 to 30 working days.');

  const before = await getSettings(db);
  await withPlatform(db, async (trx) => {
    await trx
      .updateTable('platform_setting')
      .set({
        vat_registered: i.vatRegistered,
        vat_number: number,
        vat_from: from,
        vat_rate_pct: money(i.vatRatePct),
        vat_threshold: threshold === null ? null : money(threshold),
        rest_day: i.restDay,
        grace_working_days: i.graceWorkingDays,
        updated_at: sql<Date>`now()`,
      })
      .execute();
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'platform_setting.update',
      entityType: 'platform_setting',
      before: { ...before, holidays: undefined },
      after: { ...i, vatNumber: number, vatFrom: from, vatThreshold: threshold },
      ip: who.ip,
    });
  });
  return getSettings(db);
}

export async function addHoliday(db: PlatformDb, who: Actor, day: string, name: string) {
  if (!DATE_RE.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day)
    throw new MoneyError(422, 'The day must be YYYY-MM-DD.');
  const n = name.trim();
  if (!n || n.length > 100) throw new MoneyError(422, 'Give the holiday a name (up to 100 characters).');
  await withPlatform(db, async (trx) => {
    await sql`INSERT INTO platform_holiday (day, name) VALUES (${day}::date, ${n})
              ON CONFLICT (day) DO UPDATE SET name = excluded.name`.execute(trx);
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'platform_holiday.add',
      entityType: 'platform_holiday',
      after: { day, name: n },
      ip: who.ip,
    });
  });
}

export async function removeHoliday(db: PlatformDb, who: Actor, day: string) {
  if (!DATE_RE.test(day)) throw new MoneyError(422, 'The day must be YYYY-MM-DD.');
  await withPlatform(db, async (trx) => {
    const r = await sql<{
      name: string;
    }>`DELETE FROM platform_holiday WHERE day = ${day}::date RETURNING name`.execute(trx);
    if (!r.rows[0]) throw new MoneyError(404, 'That day is not in the list.');
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'platform_holiday.remove',
      entityType: 'platform_holiday',
      before: { day, name: r.rows[0].name },
      ip: who.ip,
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Plans and platform tax defaults
// ---------------------------------------------------------------------------------------------------------------
export async function listPlans(db: PlatformDb) {
  const p = await sql<{
    code: string;
    name: string;
    monthly: string;
    yearly: string | null;
    active: boolean;
    businesses: string;
  }>`
    SELECT pl.code, pl.name, pl.price_monthly::text AS monthly, pl.price_yearly::text AS yearly, pl.is_active AS active,
           (SELECT count(DISTINCT s.tenant_id) FROM subscription s JOIN tenant t ON t.id = s.tenant_id
             WHERE s.plan_id = pl.id AND s.status = 'active' AND t.status = 'active')::text AS businesses
    FROM plan pl ORDER BY pl.price_monthly, pl.code`.execute(db);
  const t = await sql<{ kind: string; name: string; rate: string }>`
    SELECT kind, name, rate_pct::text AS rate FROM platform_tax_default ORDER BY kind`.execute(db);
  return {
    plans: p.rows.map((x) => ({
      code: x.code,
      name: x.name,
      priceMonthly: x.monthly,
      priceYearly: x.yearly,
      active: x.active,
      businesses: Number(x.businesses),
    })),
    taxDefaults: t.rows.map((x) => ({ kind: x.kind, name: x.name, ratePct: x.rate })),
  };
}

/** A price change touches only payments recorded after it: existing payment and subscription rows keep their amounts. */
export async function savePlan(
  db: PlatformDb,
  who: Actor,
  code: string,
  i: { priceMonthly: string; priceYearly: string | null; active: boolean },
) {
  const amount = /^\d{1,16}(\.\d{1,2})?$/;
  if (!amount.test(i.priceMonthly) || dec(i.priceMonthly).lte(0))
    throw new MoneyError(422, 'The monthly price must be an amount above zero.');
  if (i.priceYearly !== null && (!amount.test(i.priceYearly) || dec(i.priceYearly).lte(0)))
    throw new MoneyError(422, 'The yearly price must be an amount above zero, or empty.');
  await withPlatform(db, async (trx) => {
    const old = await sql<{ m: string; y: string | null; a: boolean }>`
      SELECT price_monthly::text AS m, price_yearly::text AS y, is_active AS a FROM plan WHERE code = ${code} FOR UPDATE`.execute(
      trx,
    );
    if (!old.rows[0]) throw new MoneyError(404, 'Plan not found.');
    await trx
      .updateTable('plan')
      .set({
        price_monthly: money(i.priceMonthly),
        price_yearly: i.priceYearly === null ? null : money(i.priceYearly),
        is_active: i.active,
      })
      .where('code', '=', code)
      .execute();
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'plan.update',
      entityType: 'plan',
      before: { code, priceMonthly: old.rows[0].m, priceYearly: old.rows[0].y, active: old.rows[0].a },
      after: { code, ...i },
      ip: who.ip,
    });
  });
}

const trimRate = (r: string) => (r.includes('.') ? r.replace(/0+$/, '').replace(/\.$/, '') : r);

/** D-126 default rates copied into a business when it turns tax on. Changing one affects only businesses that turn tax on later. */
export async function saveTaxDefault(db: PlatformDb, who: Actor, kind: string, ratePct: string) {
  if (kind !== 'vat' && kind !== 'withholding') throw new MoneyError(404, 'Unknown tax kind.');
  if (!/^\d{1,2}(\.\d{1,4})?$/.test(ratePct))
    throw new MoneyError(422, 'The rate must be a percentage below 100.');
  const label = `${kind === 'vat' ? 'VAT' : 'Withholding'} ${trimRate(ratePct)}%`;
  await withPlatform(db, async (trx) => {
    const old = await sql<{
      r: string;
    }>`SELECT rate_pct::text AS r FROM platform_tax_default WHERE kind = ${kind} FOR UPDATE`.execute(trx);
    await sql`UPDATE platform_tax_default SET rate_pct = ${ratePct}::numeric, name = ${label} WHERE kind = ${kind}`.execute(
      trx,
    );
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'platform_tax_default.update',
      entityType: 'platform_tax_default',
      before: { kind, ratePct: old.rows[0]?.r },
      after: { kind, ratePct },
      ip: who.ip,
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------------------------------------------
export async function inviteStaff(
  db: PlatformDb,
  config: Config,
  who: Actor,
  i: { email: string; fullName: string; role: StaffRole },
) {
  let made;
  try {
    made = await createAccount(db, config, i);
  } catch (e) {
    throw new MoneyError(409, e instanceof Error ? e.message : 'Could not create the account.');
  }
  const email = i.email.trim().toLowerCase();
  await withPlatform(db, (trx) =>
    writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'staff.invite',
      entityType: 'platform_admin',
      entityId: made.adminId,
      after: { email, role: i.role },
      ip: who.ip,
    }),
  );
  return { adminId: made.adminId, setupLink: made.setupLink, email };
}

export async function setStaffActive(db: PlatformDb, who: Actor, id: string, active: boolean) {
  await withPlatform(db, async (trx) => {
    const a = await trx
      .selectFrom('platform_admin')
      .select(['id', 'email', 'role', 'is_active'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!a) throw new MoneyError(404, 'Staff member not found.');
    if (!active) {
      if (a.id === who.adminId) throw new MoneyError(409, 'You cannot deactivate your own account.');
      if (a.role === 'owner' && a.is_active) {
        const others = await sql<{ n: string }>`
          SELECT count(*)::text AS n FROM platform_admin WHERE role = 'owner' AND is_active AND id <> ${id}`.execute(
          trx,
        );
        if (Number(others.rows[0]!.n) === 0)
          throw new MoneyError(409, 'There must be at least one active owner.');
      }
    }
    await trx.updateTable('platform_admin').set({ is_active: active }).where('id', '=', id).execute();
    if (!active)
      await trx
        .updateTable('platform_session')
        .set({ revoked_at: sql<Date>`now()` })
        .where('admin_id', '=', id)
        .where('revoked_at', 'is', null)
        .execute();
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: active ? 'staff.reactivate' : 'staff.deactivate',
      entityType: 'platform_admin',
      entityId: id,
      after: { email: a.email, active },
      ip: who.ip,
    });
  });
}
