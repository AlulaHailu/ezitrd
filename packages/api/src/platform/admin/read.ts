// The platform admin console's read screens (D-153 step 3): overview, businesses, one business, signups, audit log.
// Platform pool only. NO business data: only platform tables, the business's users (name, email, role, status, last
// sign-in) and COUNTS of trade tables (docs/plans/platform-admin.md §4 "No business data"; a test reads this file and
// fails if another table appears). Money figures are returned only when the staff member may see money (`money`).
// "Today" and months are Addis Ababa dates (UTC+3).
import { sql, type PlatformDb } from '@ezitrd/db';
import { addisDate } from '../billing';

export interface Access {
  money: boolean;
}

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString();

/** The business's current paid period (covers today) and its monthly value: a year's net / 12, rounded half-up. */
const coverage = (today: string) => sql`
  SELECT s.tenant_id, s.period_end,
         CASE p.period WHEN 'year' THEN round(p.net_amount / 12, 2) ELSE p.net_amount END AS monthly
  FROM subscription s
  JOIN LATERAL (SELECT q.period, q.net_amount FROM subscription_payment q
                 WHERE q.subscription_id = s.id AND q.status = 'paid' AND q.voided_at IS NULL
                 ORDER BY q.created_at DESC LIMIT 1) p ON true
  WHERE s.status = 'active' AND s.period_start <= ${today}::date AND s.period_end > ${today}::date`;

// ---------------------------------------------------------------------------------------------------------------
// needs attention
// ---------------------------------------------------------------------------------------------------------------
export type AttentionKind =
  | 'signup_waiting'
  | 'trial_ending'
  | 'period_ending'
  | 'grace'
  | 'readonly_interest'
  | 'system'
  | 'follow_up'
  | 'vat_watch';

export interface AttentionItem {
  kind: AttentionKind;
  tenantId: string | null;
  signupId: string | null;
  title: string;
  detail: string;
  /** Days until it matters (negative = already past). Lower = more urgent; the list is sorted by it. */
  urgency: number;
  action: 'record_payment' | 'open' | 'extend_trial' | 'system';
}

const daysBetween = (fromIso: string, toIso: string) =>
  Math.round(
    (Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`)) /
      DAY_MS,
  );

export async function attentionItems(db: PlatformDb, now: Date): Promise<AttentionItem[]> {
  const today = addisDate(now);
  const out: AttentionItem[] = [];

  const signups = await sql<{ id: string; company_name: string; email: string; expires: string }>`
    SELECT id, company_name, email, expires_at::text AS expires FROM pending_signup
    WHERE email_confirmed_at IS NOT NULL AND plan_code IS NOT NULL AND consumed_at IS NULL
      AND expires_at > ${iso(now)}::timestamptz`.execute(db);
  for (const s of signups.rows)
    out.push({
      kind: 'signup_waiting',
      tenantId: null,
      signupId: s.id,
      title: `${s.company_name}: paid signup waiting for payment`,
      detail: `${s.email}; held until ${s.expires.slice(0, 10)}`,
      urgency: daysBetween(today, addisDate(new Date(s.expires))),
      action: 'record_payment',
    });

  const trials = await sql<{ id: string; company_name: string; ends: string }>`
    SELECT id, company_name, trial_ends_at::text AS ends FROM tenant
    WHERE status = 'trial' AND trial_ends_at IS NOT NULL
      AND trial_ends_at <= ${iso(new Date(now.getTime() + 7 * DAY_MS))}::timestamptz`.execute(db);
  for (const t of trials.rows) {
    const days = daysBetween(today, addisDate(new Date(t.ends)));
    out.push({
      kind: 'trial_ending',
      tenantId: t.id,
      signupId: null,
      title: `${t.company_name}: trial ${days < 0 ? 'ended' : 'ends'} ${addisDate(new Date(t.ends))}`,
      detail:
        days < 0 ? 'The trial is over and the business has not been closed or paid' : `${days} day(s) left`,
      urgency: days,
      action: 'extend_trial',
    });
  }

  const ending = await sql<{ id: string; company_name: string; period_end: string }>`
    SELECT t.id, t.company_name, c.period_end::text AS period_end
    FROM tenant t JOIN (${coverage(today)}) c ON c.tenant_id = t.id
    WHERE t.status = 'active' AND c.period_end <= ${today}::date + 7`.execute(db);
  for (const t of ending.rows)
    out.push({
      kind: 'period_ending',
      tenantId: t.id,
      signupId: null,
      title: `${t.company_name}: paid period ends ${t.period_end}`,
      detail: `${daysBetween(today, t.period_end)} day(s) left`,
      urgency: daysBetween(today, t.period_end),
      action: 'record_payment',
    });

  const grace = await sql<{ id: string; company_name: string; grace_ends_at: string | null }>`
    SELECT id, company_name, grace_ends_at::text AS grace_ends_at FROM tenant WHERE status = 'grace'`.execute(
    db,
  );
  for (const t of grace.rows)
    out.push({
      kind: 'grace',
      tenantId: t.id,
      signupId: null,
      title: `${t.company_name}: paid period ended, in grace`,
      detail: t.grace_ends_at ? `Read-only after ${t.grace_ends_at}` : 'Read-only soon',
      urgency: t.grace_ends_at ? daysBetween(today, t.grace_ends_at) : 0,
      action: 'record_payment',
    });

  const interest = await sql<{ id: string; company_name: string; last: string }>`
    SELECT t.id, t.company_name, max(u.last_login_at)::text AS last
    FROM tenant t JOIN app_user u ON u.tenant_id = t.id
    WHERE t.status = 'read_only' AND u.last_login_at >= ${iso(new Date(now.getTime() - 7 * DAY_MS))}::timestamptz
    GROUP BY t.id, t.company_name`.execute(db);
  for (const t of interest.rows)
    out.push({
      kind: 'readonly_interest',
      tenantId: t.id,
      signupId: null,
      title: `${t.company_name}: read-only, but someone signed in recently`,
      detail: `Last sign-in ${addisDate(new Date(t.last))}: a likely buyer`,
      urgency: 30,
      action: 'open',
    });

  // Follow-up dates from notes (step 4): shown from the day they fall due until marked done.
  const fu = await sql<{
    id: string;
    business_id: string;
    company_name: string;
    follow_up: string;
    body: string;
  }>`
    SELECT n.id, n.business_id, t.company_name, n.follow_up::text, n.body
    FROM tenant_note n JOIN tenant t ON t.id = n.business_id
    WHERE n.follow_up IS NOT NULL AND n.done_at IS NULL AND n.follow_up <= ${today}::date`.execute(db);
  for (const f of fu.rows)
    out.push({
      kind: 'follow_up',
      tenantId: f.business_id,
      signupId: null,
      title: `${f.company_name}: follow-up ${f.follow_up}`,
      detail: f.body.length > 120 ? `${f.body.slice(0, 117)}...` : f.body,
      urgency: daysBetween(today, f.follow_up),
      action: 'open',
    });

  return out.sort(
    (a, b) => a.urgency - b.urgency || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// overview
// ---------------------------------------------------------------------------------------------------------------
export interface Overview {
  tiles: {
    mrr: string | null;
    collectedThisMonth: string | null;
    collectedLastMonth: string | null;
    payingBusinesses: number;
    trials: number;
    trialsEndingSoon: number;
    readOnlyOrOverdue: number;
    newBusinesses7d: number;
  };
  /** 12 months, oldest first; null without money access. */
  income: { month: string; amount: string }[] | null;
  funnel: { started: number; confirmed: number; signedIn: number; firstSale: number; paid: number };
  attention: AttentionItem[];
}

function lastMonths(today: string, n: number): string[] {
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

export async function incomeByMonth(
  db: PlatformDb,
  today: string,
): Promise<{ month: string; amount: string }[]> {
  const months = lastMonths(today, 12);
  const r = await sql<{ month: string; amount: string }>`
    SELECT to_char(coalesce(paid_at, created_at) AT TIME ZONE 'Africa/Addis_Ababa', 'YYYY-MM') AS month,
           sum(amount)::text AS amount
    FROM subscription_payment
    WHERE status = 'paid' AND voided_at IS NULL
      AND to_char(coalesce(paid_at, created_at) AT TIME ZONE 'Africa/Addis_Ababa', 'YYYY-MM') >= ${months[0]!}
    GROUP BY 1`.execute(db);
  const by = new Map(r.rows.map((x) => [x.month, x.amount]));
  return months.map((month) => ({ month, amount: by.get(month) ?? '0.00' }));
}

export async function overview(db: PlatformDb, now: Date, access: Access): Promise<Overview> {
  const today = addisDate(now);
  const t = await sql<{
    mrr: string;
    paying: string;
    trials: string;
    ending: string;
    overdue: string;
    fresh: string;
  }>`
    SELECT (SELECT coalesce(sum(c.monthly), 0) FROM (${coverage(today)}) c JOIN tenant t ON t.id = c.tenant_id WHERE t.status = 'active')::text AS mrr,
           (SELECT count(*) FROM (${coverage(today)}) c JOIN tenant t ON t.id = c.tenant_id WHERE t.status = 'active')::text AS paying,
           (SELECT count(*) FROM tenant WHERE status = 'trial')::text AS trials,
           (SELECT count(*) FROM tenant WHERE status = 'trial' AND trial_ends_at IS NOT NULL
               AND trial_ends_at <= ${iso(new Date(now.getTime() + 7 * DAY_MS))}::timestamptz)::text AS ending,
           (SELECT count(*) FROM tenant WHERE status IN ('grace', 'read_only'))::text AS overdue,
           (SELECT count(*) FROM tenant WHERE created_at >= ${iso(new Date(now.getTime() - 7 * DAY_MS))}::timestamptz)::text AS fresh`.execute(
    db,
  );
  const r = t.rows[0]!;

  let income: Overview['income'] = null;
  let thisMonth: string | null = null;
  let lastMonth: string | null = null;
  if (access.money) {
    income = await incomeByMonth(db, today);
    thisMonth = income.at(-1)!.amount;
    lastMonth = income.at(-2)!.amount;
  }

  const since = iso(new Date(now.getTime() - 30 * DAY_MS));
  const f = await sql<{ started: string; confirmed: string; signed: string; sold: string; paid: string }>`
    SELECT count(*)::text AS started,
           count(*) FILTER (WHERE email_confirmed_at IS NOT NULL)::text AS confirmed,
           count(*) FILTER (WHERE created_tenant_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM app_user u WHERE u.tenant_id = created_tenant_id AND u.last_login_at IS NOT NULL))::text AS signed,
           count(*) FILTER (WHERE created_tenant_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM sale s WHERE s.tenant_id = created_tenant_id AND s.status = 'posted'))::text AS sold,
           count(*) FILTER (WHERE created_tenant_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM subscription_payment p WHERE p.tenant_id = created_tenant_id
                AND p.status = 'paid' AND p.voided_at IS NULL))::text AS paid
    FROM pending_signup WHERE created_at >= ${since}::timestamptz`.execute(db);
  const fr = f.rows[0]!;

  return {
    tiles: {
      mrr: access.money ? r.mrr : null,
      collectedThisMonth: thisMonth,
      collectedLastMonth: lastMonth,
      payingBusinesses: Number(r.paying),
      trials: Number(r.trials),
      trialsEndingSoon: Number(r.ending),
      readOnlyOrOverdue: Number(r.overdue),
      newBusinesses7d: Number(r.fresh),
    },
    income,
    funnel: {
      started: Number(fr.started),
      confirmed: Number(fr.confirmed),
      signedIn: Number(fr.signed),
      firstSale: Number(fr.sold),
      paid: Number(fr.paid),
    },
    attention: await attentionItems(db, now),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// businesses
// ---------------------------------------------------------------------------------------------------------------
export const BUSINESS_VIEWS = ['all', 'trials', 'paying', 'overdue', 'read_only', 'closed'] as const;
export type BusinessView = (typeof BUSINESS_VIEWS)[number];

export interface BusinessFilter {
  view?: BusinessView;
  plan?: string;
  q?: string;
  endsSoon?: boolean;
  idle14?: boolean;
}

export interface BusinessRow {
  id: string;
  name: string;
  adminEmail: string | null;
  status: string;
  planCode: string | null;
  planName: string | null;
  trialEndsAt: string | null;
  paidUntil: string | null;
  graceEndsAt: string | null;
  users: number;
  lastActivity: string | null;
  createdAt: string;
  monthlyValue: string | null;
}

const VIEW_STATUS: Record<Exclude<BusinessView, 'all'>, string> = {
  trials: 'trial',
  paying: 'active',
  overdue: 'grace',
  read_only: 'read_only',
  closed: 'closed',
};

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const LIST_LIMIT = 200;

export async function businessList(
  db: PlatformDb,
  now: Date,
  f: BusinessFilter,
  access: Access,
): Promise<{ rows: BusinessRow[]; total: number }> {
  const today = addisDate(now);
  const where = [sql`true`];
  if (f.view && f.view !== 'all') where.push(sql`t.status = ${VIEW_STATUS[f.view]}`);
  if (f.plan) where.push(sql`pl.code = ${f.plan}`);
  if (f.q?.trim()) {
    const like = `%${likeEscape(f.q.trim())}%`;
    where.push(sql`(t.company_name ILIKE ${like} ESCAPE '\\' OR EXISTS (
      SELECT 1 FROM app_user u WHERE u.tenant_id = t.id AND u.email ILIKE ${like} ESCAPE '\\'))`);
  }
  if (f.endsSoon)
    where.push(sql`(t.status = 'grace'
      OR (t.status = 'trial' AND t.trial_ends_at <= ${iso(new Date(now.getTime() + 7 * DAY_MS))}::timestamptz)
      OR (t.status = 'active' AND mv.period_end <= ${today}::date + 7))`);
  if (f.idle14)
    where.push(sql`coalesce((SELECT max(u.last_login_at) FROM app_user u WHERE u.tenant_id = t.id), t.created_at)
      < ${iso(new Date(now.getTime() - 14 * DAY_MS))}::timestamptz`);

  const res = await sql<{
    id: string;
    name: string;
    admin_email: string | null;
    status: string;
    plan_code: string | null;
    plan_name: string | null;
    trial_ends_at: string | null;
    paid_until: string | null;
    grace_ends_at: string | null;
    users: string;
    last_activity: string | null;
    created_at: string;
    monthly: string | null;
    total: string;
  }>`
    SELECT t.id, t.company_name AS name, t.status, pl.code AS plan_code, pl.name AS plan_name,
           t.trial_ends_at::text AS trial_ends_at, t.grace_ends_at::text AS grace_ends_at, t.created_at::text AS created_at,
           (SELECT max(s.period_end)::text FROM subscription s WHERE s.tenant_id = t.id AND s.status = 'active') AS paid_until,
           (SELECT count(*) FROM app_user u WHERE u.tenant_id = t.id AND u.is_active)::text AS users,
           (SELECT max(u.last_login_at)::text FROM app_user u WHERE u.tenant_id = t.id) AS last_activity,
           (SELECT u.email FROM app_user u JOIN role r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
             WHERE u.tenant_id = t.id AND r.code = 'admin' ORDER BY u.created_at LIMIT 1) AS admin_email,
           mv.monthly::text AS monthly,
           count(*) OVER ()::text AS total
    FROM tenant t
    LEFT JOIN plan pl ON pl.id = t.plan_id
    LEFT JOIN LATERAL (SELECT c.period_end, c.monthly FROM (${coverage(today)}) c WHERE c.tenant_id = t.id) mv ON true
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY t.created_at DESC, t.id
    LIMIT ${LIST_LIMIT}`.execute(db);

  return {
    total: res.rows[0] ? Number(res.rows[0].total) : 0,
    rows: res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      adminEmail: r.admin_email,
      status: r.status,
      planCode: r.plan_code,
      planName: r.plan_name,
      trialEndsAt: r.trial_ends_at,
      paidUntil: r.paid_until,
      graceEndsAt: r.grace_ends_at,
      users: Number(r.users),
      lastActivity: r.last_activity,
      createdAt: r.created_at,
      monthlyValue: access.money ? r.monthly : null,
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// one business
// ---------------------------------------------------------------------------------------------------------------
export interface BusinessDetail {
  summary: {
    id: string;
    name: string;
    status: string;
    planCode: string | null;
    planName: string | null;
    trialEndsAt: string | null;
    graceEndsAt: string | null;
    paidUntil: string | null;
    createdAt: string;
    adminName: string | null;
    adminEmail: string | null;
    phone: string | null;
    language: string;
    signupType: 'trial' | 'pay_first' | 'by_hand';
    lastSignIn: string | null;
  };
  usage: { users: number; stores: number; items: number; documentsThisMonth: number };
  subscriptions: { id: string; start: string; end: string; status: string }[];
  /** null without money access */
  payments:
    | {
        id: string;
        at: string | null;
        planPeriod: string | null;
        period: string | null;
        amount: string;
        net: string;
        vat: string;
        method: string;
        reference: string | null;
        note: string | null;
        status: string;
        voided: boolean;
        voidReason: string | null;
        recordedBy: string | null;
      }[]
    | null;
  users: {
    id: string;
    name: string;
    email: string;
    role: string;
    active: boolean;
    locked: boolean;
    lastSignIn: string | null;
  }[];
  history: AuditEntry[];
}

export async function businessDetail(
  db: PlatformDb,
  now: Date,
  tenantId: string,
  access: Access,
): Promise<BusinessDetail | null> {
  const today = addisDate(now);
  const monthStart = `${today.slice(0, 7)}-01`;
  const head = await sql<{
    id: string;
    name: string;
    status: string;
    plan_code: string | null;
    plan_name: string | null;
    trial_ends_at: string | null;
    grace_ends_at: string | null;
    created_at: string;
    language: string;
    paid_until: string | null;
    signup_plan: string | null;
    signup_phone: string | null;
    has_signup: boolean;
    admin_name: string | null;
    admin_email: string | null;
    last_sign_in: string | null;
    users: string;
    stores: string;
    items: string;
    docs: string;
  }>`
    SELECT t.id, t.company_name AS name, t.status, pl.code AS plan_code, pl.name AS plan_name,
           t.trial_ends_at::text AS trial_ends_at, t.grace_ends_at::text AS grace_ends_at, t.created_at::text AS created_at,
           t.default_language AS language,
           (SELECT max(s.period_end)::text FROM subscription s WHERE s.tenant_id = t.id AND s.status = 'active') AS paid_until,
           (SELECT g.plan_code FROM pending_signup g WHERE g.created_tenant_id = t.id ORDER BY g.created_at LIMIT 1) AS signup_plan,
           (SELECT g.phone FROM pending_signup g WHERE g.created_tenant_id = t.id ORDER BY g.created_at LIMIT 1) AS signup_phone,
           EXISTS (SELECT 1 FROM pending_signup g WHERE g.created_tenant_id = t.id) AS has_signup,
           (SELECT u.full_name FROM app_user u JOIN role r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
             WHERE u.tenant_id = t.id AND r.code = 'admin' ORDER BY u.created_at LIMIT 1) AS admin_name,
           (SELECT u.email FROM app_user u JOIN role r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
             WHERE u.tenant_id = t.id AND r.code = 'admin' ORDER BY u.created_at LIMIT 1) AS admin_email,
           (SELECT max(u.last_login_at)::text FROM app_user u WHERE u.tenant_id = t.id) AS last_sign_in,
           (SELECT count(*) FROM app_user u WHERE u.tenant_id = t.id AND u.is_active)::text AS users,
           (SELECT count(*) FROM store WHERE tenant_id = t.id)::text AS stores,
           (SELECT count(*) FROM item WHERE tenant_id = t.id)::text AS items,
           ((SELECT count(*) FROM sale WHERE tenant_id = t.id AND status = 'posted' AND sale_date >= ${monthStart}::date)
          + (SELECT count(*) FROM purchase WHERE tenant_id = t.id AND status = 'posted' AND purchase_date >= ${monthStart}::date))::text AS docs
    FROM tenant t LEFT JOIN plan pl ON pl.id = t.plan_id
    WHERE t.id = ${tenantId}::uuid`.execute(db);
  const h = head.rows[0];
  if (!h) return null;

  const subs = await sql<{ id: string; start: string; end: string; status: string }>`
    SELECT id, period_start::text AS start, period_end::text AS end, status FROM subscription
    WHERE tenant_id = ${tenantId}::uuid ORDER BY period_start DESC, created_at DESC`.execute(db);

  let payments: BusinessDetail['payments'] = null;
  if (access.money) {
    const p = await sql<{
      id: string;
      at: string | null;
      plan_name: string | null;
      period: string | null;
      amount: string;
      net: string;
      vat: string;
      method: string;
      reference: string | null;
      note: string | null;
      status: string;
      voided_at: string | null;
      void_reason: string | null;
      recorded_by: string | null;
    }>`
      SELECT p.id, coalesce(p.paid_at, p.created_at)::text AS at, pl.name AS plan_name, p.period,
             p.amount::text AS amount, p.net_amount::text AS net, p.vat_amount::text AS vat,
             p.method, p.reference, p.note, p.status, p.voided_at::text AS voided_at, p.void_reason,
             (SELECT a.email FROM platform_admin a WHERE a.id = p.recorded_by) AS recorded_by
      FROM subscription_payment p
      JOIN subscription s ON s.id = p.subscription_id
      LEFT JOIN plan pl ON pl.id = s.plan_id
      WHERE p.tenant_id = ${tenantId}::uuid
      ORDER BY coalesce(p.paid_at, p.created_at) DESC, p.created_at DESC`.execute(db);
    payments = p.rows.map((x) => ({
      id: x.id,
      at: x.at,
      planPeriod: x.plan_name,
      period: x.period,
      amount: x.amount,
      net: x.net,
      vat: x.vat,
      method: x.method,
      reference: x.reference,
      note: x.note,
      status: x.status,
      voided: x.voided_at !== null,
      voidReason: x.void_reason,
      recordedBy: x.recorded_by,
    }));
  }

  const users = await sql<{
    id: string;
    name: string;
    email: string;
    role: string;
    active: boolean;
    locked: boolean;
    last: string | null;
  }>`
    SELECT u.id, u.full_name AS name, u.email, r.name AS role, u.is_active AS active,
           (u.locked_until IS NOT NULL AND u.locked_until > ${iso(now)}::timestamptz) AS locked,
           u.last_login_at::text AS last
    FROM app_user u JOIN role r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
    WHERE u.tenant_id = ${tenantId}::uuid ORDER BY u.created_at, u.id`.execute(db);

  return {
    summary: {
      id: h.id,
      name: h.name,
      status: h.status,
      planCode: h.plan_code,
      planName: h.plan_name,
      trialEndsAt: h.trial_ends_at,
      graceEndsAt: h.grace_ends_at,
      paidUntil: h.paid_until,
      createdAt: h.created_at,
      adminName: h.admin_name,
      adminEmail: h.admin_email,
      phone: h.signup_phone,
      language: h.language,
      signupType: !h.has_signup ? 'by_hand' : h.signup_plan ? 'pay_first' : 'trial',
      lastSignIn: h.last_sign_in,
    },
    usage: {
      users: Number(h.users),
      stores: Number(h.stores),
      items: Number(h.items),
      documentsThisMonth: Number(h.docs),
    },
    subscriptions: subs.rows,
    payments,
    users: users.rows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      active: u.active,
      locked: u.locked,
      lastSignIn: u.last,
    })),
    history: (await auditLog(db, { tenantId, limit: 50 })).entries,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// signups
// ---------------------------------------------------------------------------------------------------------------
export interface SignupRow {
  id: string;
  companyName: string;
  email: string;
  phone: string | null;
  planCode: string | null;
  billingPeriod: string | null;
  language: string;
  createdAt: string;
  expiresAt: string;
}

export async function signupLists(
  db: PlatformDb,
  now: Date,
): Promise<{
  waiting: SignupRow[];
  unconfirmed: SignupRow[];
  blocked: { outcome: string; count: number }[];
}> {
  const rows = async (cond: ReturnType<typeof sql>) => {
    const r = await sql<{
      id: string;
      company_name: string;
      email: string;
      phone: string | null;
      plan_code: string | null;
      billing_period: string | null;
      language: string;
      created_at: string;
      expires_at: string;
    }>`
      SELECT id, company_name, email, phone, plan_code, billing_period, language,
             created_at::text AS created_at, expires_at::text AS expires_at
      FROM pending_signup
      WHERE consumed_at IS NULL AND expires_at > ${iso(now)}::timestamptz AND ${cond}
      ORDER BY created_at DESC LIMIT 200`.execute(db);
    return r.rows.map((x) => ({
      id: x.id,
      companyName: x.company_name,
      email: x.email,
      phone: x.phone,
      planCode: x.plan_code,
      billingPeriod: x.billing_period,
      language: x.language,
      createdAt: x.created_at,
      expiresAt: x.expires_at,
    }));
  };
  const blocked = await sql<{ outcome: string; n: string }>`
    SELECT outcome, count(*)::text AS n FROM signup_attempt
    WHERE created_at >= ${iso(new Date(now.getTime() - 7 * DAY_MS))}::timestamptz
    GROUP BY outcome ORDER BY outcome`.execute(db);
  return {
    waiting: await rows(sql`email_confirmed_at IS NOT NULL AND plan_code IS NOT NULL`),
    unconfirmed: await rows(sql`email_confirmed_at IS NULL`),
    blocked: blocked.rows.map((b) => ({ outcome: b.outcome, count: Number(b.n) })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// audit log
// ---------------------------------------------------------------------------------------------------------------
export interface AuditEntry {
  id: string;
  at: string;
  staff: string | null;
  action: string;
  tenantId: string | null;
  tenantName: string | null;
  entity: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
}

export interface AuditFilter {
  staff?: string;
  tenantId?: string;
  action?: string;
  /** Entries older than this time (ISO), for "load more". */
  before?: string;
  limit?: number;
}

export async function auditLog(db: PlatformDb, f: AuditFilter): Promise<{ entries: AuditEntry[] }> {
  const where = [sql`true`];
  if (f.staff) where.push(sql`a.admin_email ILIKE ${`%${likeEscape(f.staff)}%`} ESCAPE '\\'`);
  if (f.tenantId) where.push(sql`a.target_tenant_id = ${f.tenantId}::uuid`);
  if (f.action) where.push(sql`a.action ILIKE ${`${likeEscape(f.action)}%`} ESCAPE '\\'`);
  if (f.before) where.push(sql`a.created_at < ${f.before}::timestamptz`);
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 200);
  const r = await sql<{
    id: string;
    at: string;
    staff: string | null;
    action: string;
    tenant_id: string | null;
    tenant_name: string | null;
    entity: string | null;
    before: unknown;
    after: unknown;
    ip: string | null;
  }>`
    SELECT a.id, a.created_at::text AS at, a.admin_email AS staff, a.action, a.target_tenant_id AS tenant_id,
           t.company_name AS tenant_name, a.entity_type AS entity, a.before_data AS before, a.after_data AS after, a.ip
    FROM platform_audit a LEFT JOIN tenant t ON t.id = a.target_tenant_id
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY a.created_at DESC, a.id DESC LIMIT ${limit}`.execute(db);
  return {
    entries: r.rows.map((x) => ({
      id: x.id,
      at: x.at,
      staff: x.staff,
      action: x.action,
      tenantId: x.tenant_id,
      tenantName: x.tenant_name,
      entity: x.entity,
      before: x.before,
      after: x.after,
      ip: x.ip,
    })),
  };
}
