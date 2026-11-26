// Daily email digest (D-50, D-138). Once per user per local day, from 07:00 tenant time (ESTIMATED), each active
// user who has signed up (invite accepted) gets ONE email listing the open reminders they may see whose rule has
// the email channel. Nothing to list = no email.
//
// At most once: the digest row is written and committed BEFORE sending. If sending fails the user misses that
// day's email (logged); the reminders are still in the app. A second run the same day sends nothing.
import { sql, withTenant, type AppDb } from '@ezitrd/db';
import { isPermissionKey, REMINDER_KINDS, type PermissionKey, type ReminderKind } from '@ezitrd/shared';
import { NO_PASSWORD } from '../auth/crypto';
import { webUrl, type Config } from '../config';
import type { Mailer, MailMessage } from '../services/mail';
import { KIND_LABELS, visibleNotifications } from './reminders';

/** Local hour from which the digest goes out. ESTIMATED: before the working day. */
export const DIGEST_HOUR = 7;

export async function sendDigests(
  db: AppDb,
  tenantId: string,
  mailer: Mailer,
  config: Config,
  opts: { now?: Date; onError?: (to: string, err: unknown) => void } = {},
): Promise<{ sent: number; failed: number }> {
  const now = opts.now ?? new Date();
  const messages = await withTenant(db, tenantId, async (trx) => {
    const t = await trx
      .selectFrom('tenant')
      .select([
        'company_name',
        'subdomain',
        sql<string>`(${now.toISOString()}::timestamptz AT TIME ZONE timezone)::date::text`.as('local_date'),
        sql<number>`extract(hour FROM (${now.toISOString()}::timestamptz AT TIME ZONE timezone))::int`.as(
          'local_hour',
        ),
      ])
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    if (t.local_hour < DIGEST_HOUR) return [];

    const users = await trx
      .selectFrom('app_user as u')
      .leftJoin('role_permission as rp', (j) =>
        j.onRef('rp.tenant_id', '=', 'u.tenant_id').onRef('rp.role_id', '=', 'u.role_id'),
      )
      .select([
        'u.id',
        'u.email',
        'u.full_name',
        sql<string[]>`array_remove(array_agg(rp.permission_key), NULL)`.as('perms'),
      ])
      .where('u.tenant_id', '=', tenantId)
      .where('u.is_active', '=', true)
      .where('u.password_hash', '<>', NO_PASSWORD)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('notification_digest as d')
              .select('d.user_id')
              .whereRef('d.tenant_id', '=', 'u.tenant_id')
              .whereRef('d.user_id', '=', 'u.id')
              .where('d.sent_on', '=', t.local_date),
          ),
        ),
      )
      .groupBy(['u.id', 'u.email', 'u.full_name'])
      .orderBy('u.id')
      .execute();

    const out: MailMessage[] = [];
    for (const u of users) {
      const permissions = new Set(u.perms.filter(isPermissionKey)) as ReadonlySet<PermissionKey>;
      const list = await visibleNotifications(trx, tenantId, { id: u.id, permissions }, { channel: 'email' });
      if (list.length === 0) continue;
      const inserted = await trx
        .insertInto('notification_digest')
        .values({
          tenant_id: tenantId,
          user_id: u.id,
          sent_on: t.local_date,
          notification_count: list.length,
        })
        .onConflict((oc) => oc.doNothing())
        .returning('user_id')
        .executeTakeFirst();
      if (!inserted) continue; // another run got there first

      const sections = REMINDER_KINDS.map((kind: ReminderKind) => {
        const items = list.filter((n) => n.kind === kind);
        if (items.length === 0) return '';
        return `${KIND_LABELS[kind]}\n${items.map((n) => `- ${n.title}. ${n.body ?? ''}`.trimEnd()).join('\n')}\n`;
      }).filter(Boolean);
      const n = list.length;
      out.push({
        to: u.email,
        subject: `${t.company_name}: ${n} reminder${n === 1 ? '' : 's'} for today`,
        text:
          `Hello ${u.full_name},\n\n${n} reminder${n === 1 ? '' : 's'} for ${t.company_name} today:\n\n` +
          `${sections.join('\n')}\nOpen EziTrd to see them:\n${webUrl(config, t.subdomain, '/notifications')}\n\n` +
          `You get this email once a day while there are open reminders. An Admin can change this in Settings -> Reminders.\n`,
      });
    }
    return out;
  });

  let sent = 0;
  let failed = 0;
  for (const m of messages) {
    try {
      await mailer.send(m);
      sent += 1;
    } catch (err) {
      failed += 1;
      opts.onError?.(m.to, err);
    }
  }
  return { sent, failed };
}
