// Self-signup and manual plan activation (D-17, D-147). PLATFORM connection (all tenants, D-150): these run before any
// tenant exists, so there is no tenant context to work in. Called only from platform/apex.ts (the ezitrd.com API)
// and the billing:activate CLI.
//
// Flow:
//   requestSignup  -> pending_signup row (token stored hashed) + email with a link to <apex>/signup/confirm
//   confirmSignup  -> trial: workspace created at once (30 days), the browser goes to the invite page
//                     paid:  email confirmed, address held 14 days, payment instructions; workspace NOT created
//   activatePlan   -> the owner confirms a payment: existing workspace -> active; held paid signup -> created active
import { sql, withPlatform, type PlatformDb, type PlatformTx } from '@ezitrd/db';
import type { SignupInput } from '@ezitrd/shared';
import { apexUrl, webUrl, type Config } from '../config';
import { newOneTimeToken, sha256 } from '../auth/crypto';
import type { MailMessage } from '../services/mail';
import { createTenantInTx } from './tenants';

/** Owner (D-70, 2026-11-25): one-month trial. The landing page says 30 days. */
export const TRIAL_DAYS = 30;
/** The confirmation link works for 24 hours (the landing page says so). */
export const SIGNUP_LINK_HOURS = 24;
/** A confirmed paid signup keeps its address this long while the payment is arranged. ESTIMATED (Claude). */
export const PAID_HOLD_DAYS = 14;
/** At most this many sign-up requests per email per hour (on top of the per-IP limit). */
export const SIGNUP_PER_EMAIL_PER_HOUR = 5;

export class SignupError extends Error {
  constructor(
    public status: number,
    message: string,
    public field?: 'workspace' | 'email',
  ) {
    super(message);
  }
}

export interface Outbox {
  mails: MailMessage[];
}

const lockAddress = (trx: PlatformTx, subdomain: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtext(${'ezitrd.signup.' + subdomain}))`.execute(trx);

/** Is the address free for a new signup? (Not reserved, no workspace, no open signup by someone else.) */
async function addressProblem(
  trx: PlatformTx,
  subdomain: string,
  email: string,
): Promise<{ reserved?: true; taken?: true; ownOpenId?: string }> {
  const reserved = await trx
    .selectFrom('reserved_subdomain')
    .select('name')
    .where('name', '=', subdomain)
    .executeTakeFirst();
  if (reserved) return { reserved: true };
  const tenant = await trx
    .selectFrom('tenant')
    .select('id')
    .where('subdomain', '=', subdomain)
    .executeTakeFirst();
  if (tenant) return { taken: true };
  const open = await trx
    .selectFrom('pending_signup')
    .select(['id', 'email'])
    .where('subdomain', '=', subdomain)
    .where('consumed_at', 'is', null)
    .where('expires_at', '>', sql<Date>`now()`)
    .executeTakeFirst();
  if (!open) return {};
  // The same person asking again (lost email, changed plan): replace their request. Anyone else: taken.
  return open.email.toLowerCase() === email.toLowerCase() ? { ownOpenId: open.id } : { taken: true };
}

async function recordAttempt(
  trx: PlatformTx,
  a: { email: string | null; subdomain: string | null; ip: string | null; outcome: string },
) {
  await trx.insertInto('signup_attempt').values(a).execute();
}

/** POST /api/signup. Returns nothing on success; the caller sends the outbox AFTER the transaction commits. */
export async function requestSignup(
  db: PlatformDb,
  config: Config,
  input: SignupInput,
  ip: string | null,
  outbox: Outbox,
): Promise<void> {
  const subdomain = input.workspace;
  if (input.website) {
    // Honeypot filled: a bot. Answer like a success so it learns nothing; store nothing but the attempt.
    await withPlatform(db, (trx) =>
      recordAttempt(trx, { email: input.email, subdomain, ip, outcome: 'bot' }),
    );
    return;
  }
  await withPlatform(db, async (trx) => {
    const recent = await trx
      .selectFrom('signup_attempt')
      .select(sql<string>`count(*)`.as('n'))
      .where('email', '=', input.email)
      .where('created_at', '>', sql<Date>`now() - interval '1 hour'`)
      .executeTakeFirstOrThrow();
    if (Number(recent.n) >= SIGNUP_PER_EMAIL_PER_HOUR) {
      throw new SignupError(429, 'Too many attempts. Wait a while and try again.');
    }

    await lockAddress(trx, subdomain);
    const p = await addressProblem(trx, subdomain, input.email);
    if (p.reserved || p.taken) {
      await recordAttempt(trx, {
        email: input.email,
        subdomain,
        ip,
        outcome: p.reserved ? 'reserved' : 'taken',
      });
      // Reserved and taken read the same to the person: pick another address.
      throw new SignupError(409, 'That address is taken. Try another.', 'workspace');
    }
    if (p.ownOpenId) await trx.deleteFrom('pending_signup').where('id', '=', p.ownOpenId).execute();

    const paid = input.plan !== 'trial';
    const { token, hash } = newOneTimeToken();
    await trx
      .insertInto('pending_signup')
      .values({
        email: input.email,
        full_name: input.name,
        company_name: input.business,
        subdomain,
        phone: input.phone || null,
        language: input.language,
        plan_code: paid ? input.plan : null,
        billing_period: paid ? input.period : null,
        token_hash: hash,
        ip,
        expires_at: sql<Date>`now() + make_interval(hours => ${SIGNUP_LINK_HOURS})`,
      })
      .execute();
    await recordAttempt(trx, { email: input.email, subdomain, ip, outcome: 'ok' });

    const link = apexUrl(config, `/signup/confirm?token=${token}`);
    const address = webUrl(config, subdomain, '').replace(/^https?:\/\//, '');
    outbox.mails.push({
      to: input.email,
      subject: 'Confirm your email to open your EziTrd workspace',
      text:
        `Hello ${input.name},\n\n` +
        `Thank you for signing up ${input.business} for EziTrd.\n` +
        `Confirm your email within ${SIGNUP_LINK_HOURS} hours with this link:\n${link}\n\n` +
        (paid
          ? `After you confirm, we hold the address ${address} for you and send the payment details. ` +
            `Your workspace opens as soon as the payment is confirmed.\n`
          : `When you confirm, we create ${address} and you choose your password. Your 30-day free trial starts then.\n`) +
        `\nIf you did not sign up, ignore this email: nothing is created without the link.\n`,
    });
  });
}

export type ConfirmResult =
  | { status: 'trial'; workspace: string; next: string; trialEndsAt: string }
  | {
      status: 'awaiting_payment';
      workspace: string;
      plan: string;
      period: 'month' | 'year';
      amount: string;
      holdUntil: string;
    };

async function priceOf(trx: PlatformTx, code: string, period: 'month' | 'year') {
  const plan = await trx
    .selectFrom('plan')
    .select(['id', 'name', 'price_monthly', 'price_yearly'])
    .where('code', '=', code)
    .executeTakeFirstOrThrow();
  const amount = String(period === 'year' ? plan.price_yearly : plan.price_monthly);
  return { id: plan.id, name: plan.name, amount };
}

/** POST /api/signup/confirm. Only ever from a button press on the confirm page (never on GET: mail scanners). */
export async function confirmSignup(
  db: PlatformDb,
  config: Config,
  token: string,
  outbox: Outbox,
): Promise<ConfirmResult> {
  return withPlatform(db, async (trx) => {
    const row = await trx
      .selectFrom('pending_signup')
      .selectAll()
      .where('token_hash', '=', sha256(token))
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.consumed_at || new Date(row.expires_at as unknown as string) <= new Date()) {
      throw new SignupError(
        410,
        'This link has expired or was already used. Sign up again, or log in if your workspace exists.',
      );
    }
    await lockAddress(trx, row.subdomain);

    if (row.plan_code) {
      const period = row.billing_period as 'month' | 'year';
      const price = await priceOf(trx, row.plan_code, period);
      const first = !row.email_confirmed_at;
      const held = await trx
        .updateTable('pending_signup')
        .set({
          email_confirmed_at: row.email_confirmed_at ?? sql<Date>`now()`,
          expires_at: first ? sql<Date>`now() + make_interval(days => ${PAID_HOLD_DAYS})` : row.expires_at,
        })
        .where('id', '=', row.id)
        .returning('expires_at')
        .executeTakeFirstOrThrow();
      const holdUntil = new Date(held.expires_at as unknown as string).toISOString();
      if (first) {
        const what = `${price.name}, ETB ${price.amount} per ${period}`;
        outbox.mails.push({
          to: row.email,
          subject: `Your EziTrd workspace ${row.subdomain} is reserved`,
          text:
            `Hello ${row.full_name},\n\nYour email is confirmed. We hold the address ${row.subdomain} for ${row.company_name} ` +
            `until ${holdUntil.slice(0, 10)}.\n\nPlan: ${what} (prices exclude VAT).\n` +
            `We will contact you within one working day with the payment details. You can also write to sales@ezitrd.com.\n` +
            `Your workspace opens as soon as the payment is confirmed, and we email you a link to choose your password.\n`,
        });
        if (config.ops.alertEmail) {
          outbox.mails.push({
            to: config.ops.alertEmail,
            subject: `EziTrd: paid signup waiting for payment (${row.subdomain})`,
            text:
              `Business: ${row.company_name}\nName: ${row.full_name}\nEmail: ${row.email}\nPhone: ${row.phone ?? '-'}\n` +
              `Workspace: ${row.subdomain}\nPlan: ${what}\nHeld until: ${holdUntil}\n\n` +
              `When the payment is confirmed run:\n  pnpm billing:activate --workspace ${row.subdomain} --plan ${row.plan_code} --period ${period}\n`,
          });
        }
      }
      return {
        status: 'awaiting_payment',
        workspace: row.subdomain,
        plan: price.name,
        period,
        amount: price.amount,
        holdUntil,
      };
    }

    // Trial: create the workspace now.
    const tenantExists = await trx
      .selectFrom('tenant')
      .select('id')
      .where('subdomain', '=', row.subdomain)
      .executeTakeFirst();
    if (tenantExists)
      throw new SignupError(409, 'That address is taken. Sign up again with another address.');
    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86_400_000);
    const created = await createTenantInTx(
      trx,
      config,
      {
        subdomain: row.subdomain,
        companyName: row.company_name,
        adminEmail: row.email,
        adminName: row.full_name,
      },
      { status: 'trial', trialEndsAt, via: 'signup', language: row.language === 'am' ? 'am' : 'en' },
    );
    await trx
      .updateTable('pending_signup')
      .set({
        consumed_at: sql<Date>`now()`,
        email_confirmed_at: sql<Date>`now()`,
        created_tenant_id: created.tenantId,
      })
      .where('id', '=', row.id)
      .execute();
    // The browser goes straight to the invite page; the same link is emailed in case the tab is closed.
    outbox.mails.push(created.mail);
    return {
      status: 'trial',
      workspace: row.subdomain,
      next: created.inviteLink,
      trialEndsAt: trialEndsAt.toISOString(),
    };
  });
}

/** POST /api/auth/find-workspace: emails the workspaces this address can log in to. The caller always answers the
 *  same way, whether or not anything was found (nobody can probe which emails exist). */
export async function findWorkspaces(
  db: PlatformDb,
  config: Config,
  email: string,
  outbox: Outbox,
): Promise<void> {
  const rows = await withPlatform(db, (trx) =>
    trx
      .selectFrom('app_user as u')
      .innerJoin('tenant as t', 't.id', 'u.tenant_id')
      .select(['t.subdomain', 't.company_name'])
      .where('u.email', '=', email)
      .where('u.is_active', '=', true)
      .where('t.status', '<>', 'closed')
      .orderBy('t.company_name')
      .execute(),
  );
  if (rows.length === 0) return;
  outbox.mails.push({
    to: email,
    subject: 'Your EziTrd workspaces',
    text:
      `You asked which EziTrd workspaces you can log in to with this email address:\n\n` +
      rows.map((r) => `${r.company_name}: ${webUrl(config, r.subdomain, '/login')}`).join('\n') +
      `\n\nIf you did not ask, you can ignore this email.\n`,
  });
}

export interface Activation {
  workspace: string;
  plan: 'starter' | 'business';
  period: 'month' | 'year';
  /** First day of the paid period, YYYY-MM-DD. Default today (Addis Ababa). */
  from?: string;
}

/** billing:activate. The owner has confirmed a payment (manual activation; Chapa later). */
export async function activatePlan(
  db: PlatformDb,
  config: Config,
  a: Activation,
  outbox: Outbox,
): Promise<{ tenantId: string; created: boolean; periodEnd: string }> {
  const workspace = a.workspace.trim().toLowerCase();
  return withPlatform(db, async (trx) => {
    await lockAddress(trx, workspace);
    const price = await priceOf(trx, a.plan, a.period);
    let tenant = await trx
      .selectFrom('tenant')
      .select(['id', 'status'])
      .where('subdomain', '=', workspace)
      .executeTakeFirst();
    let created = false;
    if (!tenant) {
      const held = await trx
        .selectFrom('pending_signup')
        .selectAll()
        .where('subdomain', '=', workspace)
        .where('consumed_at', 'is', null)
        .where('email_confirmed_at', 'is not', null)
        .where('expires_at', '>', sql<Date>`now()`)
        .forUpdate()
        .executeTakeFirst();
      if (!held) throw new SignupError(404, `No workspace and no confirmed paid signup for "${workspace}".`);
      const c = await createTenantInTx(
        trx,
        config,
        {
          subdomain: workspace,
          companyName: held.company_name,
          adminEmail: held.email,
          adminName: held.full_name,
        },
        {
          status: 'active',
          planId: price.id,
          via: 'activation',
          language: held.language === 'am' ? 'am' : 'en',
        },
      );
      await trx
        .updateTable('pending_signup')
        .set({ consumed_at: sql<Date>`now()`, created_tenant_id: c.tenantId })
        .where('id', '=', held.id)
        .execute();
      outbox.mails.push(c.mail);
      tenant = { id: c.tenantId, status: 'active' };
      created = true;
    } else if (tenant.status === 'closed') {
      throw new SignupError(409, `Workspace "${workspace}" is closed.`);
    }

    const from =
      a.from ??
      (
        await sql<{ d: string }>`SELECT (now() AT TIME ZONE 'Africa/Addis_Ababa')::date::text AS d`.execute(
          trx,
        )
      ).rows[0]!.d;
    const sub = await trx
      .insertInto('subscription')
      .values({
        tenant_id: tenant.id,
        plan_id: price.id,
        period_start: from,
        period_end: sql<string>`(${from}::date + ${a.period === 'year' ? '1 year' : '1 month'}::interval)::date`,
        status: 'active',
      })
      .returning(sql<string>`period_end::text`.as('period_end'))
      .executeTakeFirstOrThrow();
    const before = tenant.status;
    await trx
      .updateTable('tenant')
      .set({ status: 'active', plan_id: price.id, trial_ends_at: null })
      .where('id', '=', tenant.id)
      .execute();
    await trx
      .insertInto('audit_log')
      .values({
        tenant_id: tenant.id,
        actor_user_id: null,
        action: 'tenant.activate',
        entity_type: 'tenant',
        entity_id: tenant.id,
        before_data: JSON.stringify({ status: before }),
        after_data: JSON.stringify({
          status: 'active',
          plan: a.plan,
          period: a.period,
          amount: price.amount,
          period_start: from,
          period_end: sub.period_end,
          via: 'billing:activate',
        }),
      })
      .execute();
    return { tenantId: tenant.id, created, periodEnd: sub.period_end };
  });
}

/** Scheduled (platform): trials past their end stop accepting new entries (read-only, records kept), and old
 *  signup rows are deleted. Returns how many tenants moved to read-only. */
export async function expireTrials(db: PlatformDb): Promise<number> {
  return withPlatform(db, async (trx) => {
    const ended = await trx
      .updateTable('tenant')
      .set({ status: 'read_only' })
      .where('status', '=', 'trial')
      .where('trial_ends_at', 'is not', null)
      .where('trial_ends_at', '<=', sql<Date>`now()`)
      .returning(['id', 'trial_ends_at'])
      .execute();
    for (const t of ended) {
      await trx
        .insertInto('audit_log')
        .values({
          tenant_id: t.id,
          actor_user_id: null,
          action: 'tenant.trial_ended',
          entity_type: 'tenant',
          entity_id: t.id,
          before_data: JSON.stringify({ status: 'trial' }),
          after_data: JSON.stringify({ status: 'read_only', trial_ends_at: t.trial_ends_at }),
        })
        .execute();
    }
    // Requests nobody confirmed (and held paid signups never paid) go after 7 days; used ones after 90.
    await trx
      .deleteFrom('pending_signup')
      .where((eb) =>
        eb.or([
          eb.and([
            eb('consumed_at', 'is', null),
            eb('expires_at', '<', sql<Date>`now() - interval '7 days'`),
          ]),
          eb('consumed_at', '<', sql<Date>`now() - interval '90 days'`),
        ]),
      )
      .execute();
    await trx
      .deleteFrom('signup_attempt')
      .where('created_at', '<', sql<Date>`now() - interval '90 days'`)
      .execute();
    return ended.length;
  });
}
