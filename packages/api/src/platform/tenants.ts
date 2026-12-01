// Tenant creation on the PLATFORM connection (all tenants, D-150). Phase 1 uses it from the tenant:create CLI;
// Phase 6 self-signup will call the same function after email confirmation.
// Everything happens in ONE transaction: tenant row, provision_tenant_defaults, first Admin, invite, audit.
import { createPlatformDb, sql, withPlatform, type PlatformDb, type PlatformTx } from '@ezitrd/db';
import { email as emailSchema, SUBDOMAIN_RE, type Language } from '@ezitrd/shared';
import type { Config } from '../config';
import { NO_PASSWORD } from '../auth/crypto';
import { createInvite } from '../services/invites';
import type { MailMessage } from '../services/mail';

export function openPlatformDb(config: Config, max = 2): PlatformDb {
  return createPlatformDb({ database: config.database, max });
}

export interface NewTenant {
  subdomain: string;
  companyName: string;
  adminEmail: string;
  adminName: string;
}

export class TenantInputError extends Error {}

/** How the tenant starts. Default (tenant:create): trial with no end date (the owner's hand-made tenants). */
export interface TenantStart {
  status?: 'trial' | 'active';
  trialEndsAt?: Date | null;
  planId?: string | null;
  /** Written into the audit row: 'platform' (CLI), 'signup' (self-signup), 'activation' (billing:activate). */
  via?: string;
  /** D-149: the signup language; the company default and the first Admin's language. */
  language?: Language;
}

export interface CreatedTenant {
  tenantId: string;
  adminUserId: string;
  inviteLink: string;
  mail: MailMessage;
}

export async function createTenant(
  db: PlatformDb,
  config: Config,
  input: NewTenant,
  start: TenantStart = {},
): Promise<CreatedTenant> {
  return withPlatform(db, (trx) => createTenantInTx(trx, config, input, start));
}

/** Same as createTenant, inside a transaction the caller already holds (self-signup confirms and creates in one). */
export async function createTenantInTx(
  trx: PlatformTx,
  config: Config,
  input: NewTenant,
  start: TenantStart = {},
): Promise<CreatedTenant> {
  const subdomain = input.subdomain.trim().toLowerCase();
  if (!SUBDOMAIN_RE.test(subdomain)) {
    throw new TenantInputError(
      'Subdomain must be 3-30 characters: a-z, 0-9 and "-", not starting or ending with "-".',
    );
  }
  const adminEmail = emailSchema.safeParse(input.adminEmail);
  if (!adminEmail.success) throw new TenantInputError('Admin email is not valid.');
  const companyName = input.companyName.trim();
  if (!companyName) throw new TenantInputError('Company name is required.');

  const reserved = await trx
    .selectFrom('reserved_subdomain')
    .select('name')
    .where('name', '=', subdomain)
    .executeTakeFirst();
  if (reserved) throw new TenantInputError(`"${subdomain}" is reserved.`);
  const taken = await trx
    .selectFrom('tenant')
    .select('id')
    .where('subdomain', '=', subdomain)
    .executeTakeFirst();
  if (taken) throw new TenantInputError(`"${subdomain}" is already taken.`);

  // Hand-made tenants (tenant:create): 'trial' with no end date. Self-signup: 30-day trial or active (D-147).
  const tenant = await trx
    .insertInto('tenant')
    .values({
      subdomain,
      company_name: companyName,
      status: start.status ?? 'trial',
      trial_ends_at: start.trialEndsAt ?? null,
      plan_id: start.planId ?? null,
      default_language: start.language ?? 'en',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const { rows } = await sql<{
    r: string;
  }>`SELECT provision_tenant_defaults(${tenant.id}::uuid) AS r`.execute(trx);
  const adminRoleId = rows[0]!.r;

  const admin = await trx
    .insertInto('app_user')
    .values({
      tenant_id: tenant.id,
      email: adminEmail.data,
      full_name: input.adminName.trim() || adminEmail.data,
      password_hash: NO_PASSWORD,
      role_id: adminRoleId,
      language: start.language ?? 'en',
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  const { mail, link } = await createInvite(
    trx,
    config,
    { tenantId: tenant.id, subdomain, companyName },
    { id: admin.id, email: adminEmail.data, fullName: input.adminName.trim() || adminEmail.data },
  );

  await trx
    .insertInto('audit_log')
    .values({
      tenant_id: tenant.id,
      actor_user_id: null,
      action: 'tenant.create',
      entity_type: 'tenant',
      entity_id: tenant.id,
      after_data: JSON.stringify({
        subdomain,
        company_name: companyName,
        admin_email: adminEmail.data,
        status: start.status ?? 'trial',
        trial_ends_at: start.trialEndsAt ?? null,
        via: start.via ?? 'platform',
      }),
    })
    .execute();

  return { tenantId: tenant.id, adminUserId: admin.id, inviteLink: link, mail };
}
