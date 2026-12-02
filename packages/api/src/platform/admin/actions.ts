// Console actions (D-153 step 4). Every action is ONE platform transaction: the change, the business's own audit_log
// row (so the business can see what happened) and the console's platform_audit row. Emails are returned in an outbox
// and sent by the caller AFTER the commit. Platform pool only. The console never sets or sees a password: a user gets
// a link to choose their own.
import { sql, withPlatform, type PlatformDb, type PlatformTx } from '@ezitrd/db';
import { newOneTimeToken } from '../../auth/crypto';
import { NO_PASSWORD } from '../../auth/crypto';
import { webUrl, type Config } from '../../config';
import { HttpError } from '../../http/errors';
import { createInvite } from '../../services/invites';
import type { MailMessage } from '../../services/mail';
import { addisDate, BillingError, recordPaymentInTx, voidPayment, type PaymentInput } from '../billing';
import { writePlatformAudit } from './accounts';

export interface Actor {
  adminId: string;
  email: string;
  ip: string | null;
}
export interface Outbox {
  mails: MailMessage[];
}

const fail = (status: number, code: string, message: string) => new HttpError(status, code, message);
const NOT_FOUND = () => fail(404, 'NOT_FOUND', 'Not found');

/** Both audit logs, same transaction. */
async function audit(
  trx: PlatformTx,
  who: Actor,
  tenantId: string,
  action: string,
  entityType: string,
  entityId: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): Promise<void> {
  await trx
    .insertInto('audit_log')
    .values({
      tenant_id: tenantId,
      actor_user_id: null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      before_data: before ? JSON.stringify(before) : null,
      after_data: after ? JSON.stringify({ ...after, via: 'console' }) : null,
    })
    .execute();
  await writePlatformAudit(trx, {
    adminId: who.adminId,
    email: who.email,
    action,
    tenantId,
    entityType,
    entityId,
    before,
    after,
    ip: who.ip,
  });
}

interface TenantRow {
  id: string;
  company_name: string;
  status: string;
  trial_ends_at: Date | null;
  closed_at: Date | null;
}
async function lockTenant(trx: PlatformTx, id: string): Promise<TenantRow> {
  const t = await trx
    .selectFrom('tenant')
    .select(['id', 'company_name', 'status', 'trial_ends_at', 'closed_at'])
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!t) throw NOT_FOUND();
  return t as TenantRow;
}

const reasonOf = (r: string | undefined): string => {
  const s = (r ?? '').trim();
  if (!s) throw fail(400, 'REASON_REQUIRED', 'A reason is required.');
  return s.slice(0, 500);
};

// -------------------------------------------------------------------------------------------------------------------
// money
// -------------------------------------------------------------------------------------------------------------------
export async function recordBusinessPayment(
  db: PlatformDb,
  who: Actor,
  tenantId: string,
  input: Omit<PaymentInput, 'tenantId' | 'adminId' | 'adminEmail' | 'ip' | 'via' | 'method'>,
) {
  try {
    return await withPlatform(db, (trx) =>
      recordPaymentInTx(trx, {
        ...input,
        tenantId,
        adminId: who.adminId,
        adminEmail: who.email,
        ip: who.ip,
        via: 'console',
      }),
    );
  } catch (e) {
    throw billingToHttp(e);
  }
}

export async function voidBusinessPayment(db: PlatformDb, who: Actor, paymentId: string, reason: string) {
  try {
    await voidPayment(db, { paymentId, reason, adminId: who.adminId, adminEmail: who.email, ip: who.ip });
  } catch (e) {
    throw billingToHttp(e);
  }
}

function billingToHttp(e: unknown): unknown {
  if (e instanceof BillingError) return fail(e.status, e.status === 404 ? 'NOT_FOUND' : 'BILLING', e.message);
  return e;
}

// -------------------------------------------------------------------------------------------------------------------
// trial, plan, status
// -------------------------------------------------------------------------------------------------------------------
export async function extendTrial(
  db: PlatformDb,
  who: Actor,
  tenantId: string,
  days: number,
  now = new Date(),
) {
  if (!Number.isInteger(days) || days < 1 || days > 90)
    throw fail(400, 'VALIDATION', 'Days must be a whole number from 1 to 90.');
  return withPlatform(db, async (trx) => {
    const t = await lockTenant(trx, tenantId);
    const paid = await sql<{
      n: string;
    }>`SELECT count(*) AS n FROM subscription WHERE tenant_id = ${tenantId}`.execute(trx);
    const trialLike = t.status === 'trial' || (t.status === 'read_only' && Number(paid.rows[0]!.n) === 0);
    if (!trialLike || !t.trial_ends_at)
      throw fail(409, 'NOT_A_TRIAL', 'Only a business on a trial with an end date can get a longer trial.');
    const base = Math.max(now.getTime(), t.trial_ends_at.getTime());
    const ends = new Date(base + days * 86_400_000);
    await trx
      .updateTable('tenant')
      .set({ status: 'trial', trial_ends_at: ends })
      .where('id', '=', tenantId)
      .execute();
    await audit(
      trx,
      who,
      tenantId,
      'tenant.trial_extended',
      'tenant',
      tenantId,
      { status: t.status, trial_ends_at: t.trial_ends_at },
      { status: 'trial', trial_ends_at: ends, days },
    );
    return { status: 'trial', trialEndsAt: ends.toISOString() };
  });
}

/** Changes the plan the business is on. Periods already paid keep what they paid; the next payment uses the new price. */
export async function changePlan(db: PlatformDb, who: Actor, tenantId: string, planCode: string) {
  return withPlatform(db, async (trx) => {
    const t = await lockTenant(trx, tenantId);
    if (t.status === 'closed') throw fail(409, 'CLOSED', 'This business is closed. Reopen it first.');
    const plan = await trx
      .selectFrom('plan')
      .select(['id', 'code'])
      .where('code', '=', planCode)
      .executeTakeFirst();
    if (!plan) throw fail(404, 'NOT_FOUND', `Unknown plan "${planCode}".`);
    const cur = await sql<{ code: string | null }>`
      SELECT p.code FROM tenant t LEFT JOIN plan p ON p.id = t.plan_id WHERE t.id = ${tenantId}`.execute(trx);
    const before = cur.rows[0]?.code ?? null;
    if (before === plan.code) throw fail(409, 'NO_CHANGE', 'The business is already on this plan.');
    await trx.updateTable('tenant').set({ plan_id: plan.id }).where('id', '=', tenantId).execute();
    await audit(
      trx,
      who,
      tenantId,
      'tenant.plan_changed',
      'tenant',
      tenantId,
      { plan: before },
      { plan: plan.code },
    );
    return { plan: plan.code };
  });
}

export type StatusChange = 'read_only' | 'closed' | 'reopen';

export async function changeStatus(
  db: PlatformDb,
  who: Actor,
  tenantId: string,
  input: { to: StatusChange; reason?: string; confirmName?: string },
  now = new Date(),
) {
  const reason = reasonOf(input.reason);
  return withPlatform(db, async (trx) => {
    const t = await lockTenant(trx, tenantId);
    let next: string;
    let closedAt: Date | null = t.closed_at;
    if (input.to === 'reopen') {
      if (t.status !== 'closed' && t.status !== 'read_only')
        throw fail(409, 'NO_CHANGE', 'Only a closed or read-only business can be reopened.');
      const today = addisDate(now);
      const covered = await sql<{ n: string }>`
        SELECT count(*) AS n FROM subscription
        WHERE tenant_id = ${tenantId} AND status = 'active' AND period_start <= ${today}::date AND period_end > ${today}::date`.execute(
        trx,
      );
      if (Number(covered.rows[0]!.n) > 0) next = 'active';
      else if (t.trial_ends_at && t.trial_ends_at.getTime() > now.getTime()) next = 'trial';
      else next = 'read_only';
      if (next === t.status)
        throw fail(
          409,
          'NOTHING_TO_REOPEN',
          'Nothing is paid and no trial is running: record a payment or extend the trial.',
        );
      closedAt = null;
    } else {
      if ((input.confirmName ?? '').trim() !== t.company_name)
        throw fail(400, 'NAME_MISMATCH', 'Type the business name exactly to confirm.');
      if (t.status === 'closed' || t.status === input.to)
        throw fail(
          409,
          'NO_CHANGE',
          `The business is already ${t.status === 'closed' ? 'closed' : 'read-only'}.`,
        );
      next = input.to;
      if (input.to === 'closed') closedAt = now;
    }
    await trx
      .updateTable('tenant')
      .set({ status: next, closed_at: closedAt, ...(next !== 'grace' ? { grace_ends_at: null } : {}) })
      .where('id', '=', tenantId)
      .execute();
    const action =
      input.to === 'reopen'
        ? 'tenant.reopened'
        : input.to === 'closed'
          ? 'tenant.closed'
          : 'tenant.set_read_only';
    await audit(
      trx,
      who,
      tenantId,
      action,
      'tenant',
      tenantId,
      { status: t.status },
      { status: next, reason },
    );
    return { status: next };
  });
}

// -------------------------------------------------------------------------------------------------------------------
// users of a business
// -------------------------------------------------------------------------------------------------------------------
async function lockUser(trx: PlatformTx, tenantId: string, userId: string) {
  const t = await lockTenant(trx, tenantId);
  if (t.status === 'closed') throw fail(409, 'CLOSED', 'This business is closed.');
  const u = await trx
    .selectFrom('app_user')
    .select(['id', 'email', 'full_name', 'password_hash', 'is_active', 'email_verified_at'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst();
  if (!u) throw NOT_FOUND();
  return { tenant: t, user: u };
}

export async function resendInvite(
  db: PlatformDb,
  config: Config,
  who: Actor,
  tenantId: string,
  userId: string,
  outbox: Outbox,
) {
  await withPlatform(db, async (trx) => {
    const { tenant, user } = await lockUser(trx, tenantId, userId);
    if (!user.is_active) throw fail(409, 'INACTIVE', 'This user is switched off.');
    if (user.password_hash !== NO_PASSWORD)
      throw fail(
        409,
        'ALREADY_ACCEPTED',
        'This user has already chosen a password. Send a password-reset email instead.',
      );
    const sub = await trx
      .selectFrom('tenant')
      .select('subdomain')
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    const { mail } = await createInvite(
      trx,
      config,
      { tenantId, subdomain: sub.subdomain, companyName: tenant.company_name },
      { id: user.id, email: user.email, fullName: user.full_name },
    );
    outbox.mails.push(mail);
    await audit(trx, who, tenantId, 'user.invite_resent', 'app_user', userId, null, { email: user.email });
  });
}

export async function sendResetEmail(
  db: PlatformDb,
  config: Config,
  who: Actor,
  tenantId: string,
  userId: string,
  outbox: Outbox,
) {
  await withPlatform(db, async (trx) => {
    const { tenant, user } = await lockUser(trx, tenantId, userId);
    if (!user.is_active) throw fail(409, 'INACTIVE', 'This user is switched off.');
    if (user.password_hash === NO_PASSWORD)
      throw fail(
        409,
        'INVITE_PENDING',
        'This user has not accepted the invite yet. Resend the invite instead.',
      );
    await trx
      .updateTable('auth_token')
      .set({ used_at: sql<Date>`now()` })
      .where('tenant_id', '=', tenantId)
      .where('user_id', '=', userId)
      .where('purpose', '=', 'reset')
      .where('used_at', 'is', null)
      .execute();
    const { token, hash } = newOneTimeToken();
    await trx
      .insertInto('auth_token')
      .values({
        tenant_id: tenantId,
        user_id: userId,
        purpose: 'reset',
        token_hash: hash,
        expires_at: sql<Date>`now() + make_interval(mins => ${config.resetTokenTtlMin})`,
      })
      .execute();
    outbox.mails.push({
      to: user.email,
      subject: `Reset your ${tenant.company_name} password`,
      text: `Hello ${user.full_name},\n\nEziTrd support sent you this link to choose a new password for ${tenant.company_name}. It works for ${config.resetTokenTtlMin} minutes:\n${webUrl(config, `/reset-password?token=${token}`)}\n\nIf you did not ask for this, ignore this email.`,
    });
    await audit(trx, who, tenantId, 'user.reset_email_sent', 'app_user', userId, null, { email: user.email });
  });
}

export async function unlockUser(db: PlatformDb, who: Actor, tenantId: string, userId: string) {
  await withPlatform(db, async (trx) => {
    const { user } = await lockUser(trx, tenantId, userId);
    await trx
      .updateTable('app_user')
      .set({ failed_attempts: 0, locked_until: null })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', userId)
      .execute();
    await audit(trx, who, tenantId, 'user.unlocked', 'app_user', userId, null, { email: user.email });
  });
}

// -------------------------------------------------------------------------------------------------------------------
// notes and follow-ups (platform only; the business never sees them)
// -------------------------------------------------------------------------------------------------------------------
export interface NoteRow {
  id: string;
  body: string;
  followUp: string | null;
  doneAt: string | null;
  createdAt: string;
  by: string | null;
}

export async function listNotes(db: PlatformDb, tenantId: string): Promise<NoteRow[]> {
  const r = await sql<{
    id: string;
    body: string;
    follow_up: string | null;
    done_at: Date | null;
    created_at: Date;
    by: string | null;
  }>`
    SELECT n.id, n.body, n.follow_up::text AS follow_up, n.done_at, n.created_at, a.full_name AS by
    FROM tenant_note n LEFT JOIN platform_admin a ON a.id = n.created_by
    WHERE n.business_id = ${tenantId} ORDER BY n.created_at DESC LIMIT 200`.execute(db);
  return r.rows.map((x) => ({
    id: x.id,
    body: x.body,
    followUp: x.follow_up,
    doneAt: x.done_at ? x.done_at.toISOString() : null,
    createdAt: x.created_at.toISOString(),
    by: x.by,
  }));
}

export async function addNote(
  db: PlatformDb,
  who: Actor,
  tenantId: string,
  body: string,
  followUp: string | null,
) {
  const text = body.trim();
  if (!text || text.length > 2000) throw fail(400, 'VALIDATION', 'The note must be 1 to 2000 characters.');
  if (followUp !== null && !/^\d{4}-\d{2}-\d{2}$/.test(followUp))
    throw fail(400, 'VALIDATION', 'The follow-up date must be YYYY-MM-DD.');
  return withPlatform(db, async (trx) => {
    await lockTenant(trx, tenantId);
    const n = await trx
      .insertInto('tenant_note')
      .values({ business_id: tenantId, created_by: who.adminId, body: text, follow_up: followUp })
      .returning('id')
      .executeTakeFirstOrThrow();
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'note.add',
      tenantId,
      entityType: 'tenant_note',
      entityId: n.id,
      after: { followUp },
      ip: who.ip,
    });
    return { id: n.id };
  });
}

export async function finishNote(db: PlatformDb, who: Actor, noteId: string) {
  await withPlatform(db, async (trx) => {
    const n = await trx
      .updateTable('tenant_note')
      .set({ done_at: sql<Date>`now()` })
      .where('id', '=', noteId)
      .where('done_at', 'is', null)
      .returning(['id', 'business_id'])
      .executeTakeFirst();
    if (!n) throw NOT_FOUND();
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'note.done',
      tenantId: n.business_id,
      entityType: 'tenant_note',
      entityId: n.id,
      ip: who.ip,
    });
  });
}

// -------------------------------------------------------------------------------------------------------------------
// signups
// -------------------------------------------------------------------------------------------------------------------
export async function discardSignup(db: PlatformDb, who: Actor, signupId: string, reason: string) {
  const why = reasonOf(reason);
  await withPlatform(db, async (trx) => {
    const s = await trx
      .selectFrom('pending_signup')
      .select(['id', 'email', 'company_name', 'subdomain', 'consumed_at'])
      .where('id', '=', signupId)
      .forUpdate()
      .executeTakeFirst();
    if (!s) throw NOT_FOUND();
    if (s.consumed_at) throw fail(409, 'CONSUMED', 'This signup already became a business.');
    await trx.deleteFrom('pending_signup').where('id', '=', signupId).execute();
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'signup.discard',
      entityType: 'pending_signup',
      entityId: signupId,
      before: { company: s.company_name, email: s.email, workspace: s.subdomain },
      after: { reason: why },
      ip: who.ip,
    });
  });
}

/** A new confirmation link for a signup nobody has confirmed yet (the first one expires after 24 h). */
export async function resendSignup(
  db: PlatformDb,
  config: Config,
  who: Actor,
  signupId: string,
  outbox: Outbox,
) {
  await withPlatform(db, async (trx) => {
    const s = await trx
      .selectFrom('pending_signup')
      .select(['id', 'email', 'full_name', 'company_name', 'consumed_at', 'email_confirmed_at'])
      .where('id', '=', signupId)
      .forUpdate()
      .executeTakeFirst();
    if (!s) throw NOT_FOUND();
    if (s.consumed_at || s.email_confirmed_at)
      throw fail(409, 'ALREADY_CONFIRMED', 'This signup is already confirmed.');
    const { token, hash } = newOneTimeToken();
    await trx
      .updateTable('pending_signup')
      .set({ token_hash: hash, expires_at: sql<Date>`now() + interval '24 hours'` })
      .where('id', '=', signupId)
      .execute();
    outbox.mails.push({
      to: s.email,
      subject: 'Confirm your email to open your EziTrd workspace',
      text: `Hello ${s.full_name},\n\nConfirm your email for ${s.company_name} within 24 hours with this link:\n${webUrl(config, `/signup/confirm?token=${token}`)}\n\nIf you did not sign up, ignore this email.\n`,
    });
    await writePlatformAudit(trx, {
      adminId: who.adminId,
      email: who.email,
      action: 'signup.resend',
      entityType: 'pending_signup',
      entityId: signupId,
      ip: who.ip,
    });
  });
}
