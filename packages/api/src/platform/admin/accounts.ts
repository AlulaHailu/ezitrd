// Console staff accounts (D-153). Created from the command line (`pnpm admin:create`), never through any web
// route: nobody can make themselves staff, and a business user can never become staff. The account starts without
// a password; the person sets one, together with their authenticator, through a one-time link (72 h).
import { withPlatform, type PlatformDb, type PlatformTx } from '@ezitrd/db';
import { email as emailSchema } from '@ezitrd/shared';
import { NO_PASSWORD, newOneTimeToken } from '../../auth/crypto';
import { webUrl, type Config } from '../../config';

export type StaffRole = 'owner' | 'support';

export interface NewAccount {
  email: string;
  fullName: string;
  role: StaffRole;
}

export interface CreatedAccount {
  adminId: string;
  setupToken: string;
  setupLink: string;
}

export interface AuditInput {
  adminId?: string | null;
  email?: string | null;
  action: string;
  tenantId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

/** One row in the console's own audit log (append-only). Call inside the transaction of the change it records. */
export async function writePlatformAudit(trx: PlatformTx, a: AuditInput): Promise<void> {
  await trx
    .insertInto('platform_audit')
    .values({
      admin_id: a.adminId ?? null,
      admin_email: a.email ?? null,
      action: a.action,
      target_tenant_id: a.tenantId ?? null,
      entity_type: a.entityType ?? null,
      entity_id: a.entityId ?? null,
      before_data: a.before === undefined ? null : JSON.stringify(a.before),
      after_data: a.after === undefined ? null : JSON.stringify(a.after),
      ip: a.ip ?? null,
    })
    .execute();
}

/**
 * New staff account, or a fresh setup link for one who has not finished setup (the old link and any half-made
 * authenticator are dropped). Someone who has finished setup is refused: a lost authenticator is a deliberate,
 * separate recovery step, not something a second `admin:create` can do.
 */
export async function createAccount(
  db: PlatformDb,
  config: Config,
  input: NewAccount,
): Promise<CreatedAccount> {
  const email = emailSchema.safeParse(input.email);
  if (!email.success) throw new Error('The email address is not valid.');
  const fullName = input.fullName.trim() || email.data;
  const { token, hash } = newOneTimeToken();

  const adminId = await withPlatform(db, async (trx) => {
    const existing = await trx
      .selectFrom('platform_admin')
      .select(['id', 'totp_enabled_at'])
      .where('email', '=', email.data)
      .forUpdate()
      .executeTakeFirst();
    const expires = new Date(Date.now() + config.inviteTokenTtlHours * 3_600_000);
    let id: string;
    if (existing) {
      if (existing.totp_enabled_at) throw new Error(`${email.data} is already set up. Nothing was changed.`);
      await trx
        .updateTable('platform_admin')
        .set({
          full_name: fullName,
          role: input.role,
          is_active: true,
          totp_secret: null,
          setup_token_hash: hash,
          setup_expires_at: expires,
        })
        .where('id', '=', existing.id)
        .execute();
      id = existing.id;
    } else {
      const row = await trx
        .insertInto('platform_admin')
        .values({
          email: email.data,
          full_name: fullName,
          password_hash: NO_PASSWORD,
          role: input.role,
          setup_token_hash: hash,
          setup_expires_at: expires,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      id = row.id;
    }
    await writePlatformAudit(trx, {
      adminId: id,
      email: email.data,
      action: existing ? 'setup_link_reissued' : 'account_created',
      entityType: 'platform_admin',
      entityId: id,
      after: { role: input.role, via: 'cli' },
    });
    return id;
  });

  return { adminId, setupToken: token, setupLink: webUrl(config, `/admin/setup?token=${token}`) };
}
