// Invites: a new user gets an emailed one-time link to choose their own password. The Admin never sets or
// sees a password. Used by the Users admin routes and by the tenant:create CLI (platform connection).
import { sql, type DB, type Transaction } from '@ezitrd/db';
import { webUrl, type Config } from '../config';
import { newOneTimeToken } from '../auth/crypto';
import type { MailMessage } from './mail';

export async function createInvite(
  trx: Transaction<DB>,
  config: Config,
  t: { tenantId: string; subdomain: string; companyName: string },
  u: { id: string; email: string; fullName: string },
): Promise<{ mail: MailMessage; link: string }> {
  // Any older unused invite for this user stops working.
  await trx
    .updateTable('auth_token')
    .set({ used_at: sql<Date>`now()` })
    .where('tenant_id', '=', t.tenantId)
    .where('user_id', '=', u.id)
    .where('purpose', '=', 'invite')
    .where('used_at', 'is', null)
    .execute();
  const { token, hash } = newOneTimeToken();
  await trx
    .insertInto('auth_token')
    .values({
      tenant_id: t.tenantId,
      user_id: u.id,
      purpose: 'invite',
      token_hash: hash,
      expires_at: sql<Date>`now() + make_interval(hours => ${config.inviteTokenTtlHours})`,
    })
    .execute();
  const link = webUrl(config, t.subdomain, `/accept-invite?token=${token}`);
  return {
    link,
    mail: {
      to: u.email,
      subject: `You're invited to ${t.companyName} on EziTrd`,
      text: `Hello ${u.fullName},\n\nYou have been given access to ${t.companyName} on EziTrd.\nChoose your password within ${config.inviteTokenTtlHours} hours using this link:\n${link}\n`,
    },
  };
}
