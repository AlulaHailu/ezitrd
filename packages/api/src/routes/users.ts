// Users admin (permission users.manage). Users are never hard-deleted (no DELETE grant): deactivate instead.
// Rules: a tenant always keeps >= 1 active Admin (Q10, DECIDED); nobody changes their own role or deactivates
// themselves (blocks self-escalation and accidental lock-out).
import { sql, type TenantTx } from '@ezitrd/db';
import { createUserBody, updateUserBody, uuid } from '@ezitrd/shared';
import { z } from 'zod';
import { NO_PASSWORD } from '../auth/crypto';
import { badRequest, conflict, notFound } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { createInvite } from '../services/invites';
import { revokeAllSessions } from './auth';

const idParams = z.object({ id: uuid });

async function getUser(trx: TenantTx, tenantId: string, id: string) {
  const u = await trx
    .selectFrom('app_user as u')
    .innerJoin('role as r', (j) => j.onRef('r.id', '=', 'u.role_id').onRef('r.tenant_id', '=', 'u.tenant_id'))
    .select([
      'u.id',
      'u.email',
      'u.full_name',
      'u.phone',
      'u.is_active',
      'u.email_verified_at',
      'u.last_login_at',
      'u.created_at',
      'r.id as role_id',
      'r.code as role_code',
      'r.name as role_name',
    ])
    .where('u.tenant_id', '=', tenantId)
    .where('u.id', '=', id)
    .executeTakeFirst();
  return u ?? null;
}

function present(u: NonNullable<Awaited<ReturnType<typeof getUser>>>) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.full_name,
    phone: u.phone,
    isActive: u.is_active,
    status: !u.is_active ? 'inactive' : u.email_verified_at ? 'active' : 'invited',
    lastLoginAt: u.last_login_at,
    createdAt: u.created_at,
    role: { id: u.role_id, code: u.role_code, name: u.role_name },
  };
}

/** Throws 409 if removing `userId` from the active Admins would leave none. Locks the Admin rows first. */
async function assertAnotherActiveAdmin(trx: TenantTx, tenantId: string, userId: string): Promise<void> {
  const { rows } = await sql<{ id: string }>`
    SELECT u.id FROM app_user u
    JOIN role r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
    WHERE u.tenant_id = ${tenantId} AND r.code = 'admin' AND u.is_active
    ORDER BY u.id
    FOR UPDATE OF u`.execute(trx);
  if (!rows.some((r) => r.id !== userId)) throw conflict('A workspace must keep at least one active Admin.');
}

export const userRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/roles',
    auth: 'user',
    permission: 'users.manage',
    async handler({ trx, tenant }) {
      const roles = await trx
        .selectFrom('role')
        .select(['id', 'code', 'name', 'is_system'])
        .where('tenant_id', '=', tenant.id)
        .orderBy('is_system', 'desc')
        .orderBy('name')
        .execute();
      return { roles: roles.map((r) => ({ id: r.id, code: r.code, name: r.name, isSystem: r.is_system })) };
    },
  }),

  route({
    method: 'GET',
    url: '/api/users',
    auth: 'user',
    permission: 'users.manage',
    async handler({ trx, tenant }) {
      const ids = await trx
        .selectFrom('app_user')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .orderBy('full_name')
        .execute();
      const users = [];
      for (const { id } of ids) users.push(present((await getUser(trx, tenant.id, id))!));
      return { users };
    },
  }),

  route({
    method: 'GET',
    url: '/api/users/:id',
    auth: 'user',
    permission: 'users.manage',
    params: idParams,
    idOf: 'app_user',
    async handler({ trx, tenant, params }) {
      const u = await getUser(trx, tenant.id, params.id);
      if (!u) throw notFound();
      return { user: present(u) };
    },
  }),

  route({
    method: 'POST',
    url: '/api/users',
    auth: 'user',
    permission: 'users.manage',
    body: createUserBody,
    async handler(ctx) {
      const { trx, tenant, body, deps } = ctx;
      const role = await trx
        .selectFrom('role')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', body.roleId)
        .executeTakeFirst();
      if (!role) throw badRequest('Unknown role');
      const exists = await trx
        .selectFrom('app_user')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('email', '=', body.email)
        .executeTakeFirst();
      if (exists) throw conflict('A user with this email already exists in this workspace.');

      // D-149: new users start in the company's default language (from the signup language).
      const { default_language } = await trx
        .selectFrom('tenant')
        .select('default_language')
        .where('id', '=', tenant.id)
        .executeTakeFirstOrThrow();
      const created = await trx
        .insertInto('app_user')
        .values({
          tenant_id: tenant.id,
          email: body.email,
          full_name: body.fullName,
          phone: body.phone ?? null,
          password_hash: NO_PASSWORD,
          role_id: role.id,
          language: default_language,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const { mail } = await createInvite(
        trx,
        deps.config,
        { tenantId: tenant.id, subdomain: tenant.subdomain, companyName: tenant.companyName },
        { id: created.id, email: body.email, fullName: body.fullName },
      );
      const u = (await getUser(trx, tenant.id, created.id))!;
      await ctx.audit({ action: 'user.create', entityType: 'app_user', entityId: u.id, after: present(u) });
      ctx.afterCommit(() => deps.mailer.send(mail));
      ctx.status(201);
      return { user: present(u) };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/users/:id',
    auth: 'user',
    permission: 'users.manage',
    params: idParams,
    body: updateUserBody,
    idOf: 'app_user',
    async handler(ctx) {
      const { trx, tenant, params, body, user: me } = ctx;
      const before = await getUser(trx, tenant.id, params.id);
      if (!before) throw notFound();

      const roleChanges = body.roleId !== undefined && body.roleId !== before.role_id;
      const deactivates = body.isActive === false && before.is_active;
      if (params.id === me!.id && roleChanges) throw badRequest('You cannot change your own role.');
      if (params.id === me!.id && deactivates) throw badRequest('You cannot deactivate yourself.');

      let newRoleCode = before.role_code;
      if (roleChanges) {
        const role = await trx
          .selectFrom('role')
          .select(['id', 'code'])
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', body.roleId!)
          .executeTakeFirst();
        if (!role) throw badRequest('Unknown role');
        newRoleCode = role.code;
      }
      const losesAdmin =
        before.role_code === 'admin' && before.is_active && (deactivates || newRoleCode !== 'admin');
      if (losesAdmin) await assertAnotherActiveAdmin(trx, tenant.id, params.id);

      await trx
        .updateTable('app_user')
        .set({
          ...(body.fullName !== undefined ? { full_name: body.fullName } : {}),
          ...(body.phone !== undefined ? { phone: body.phone } : {}),
          ...(roleChanges ? { role_id: body.roleId! } : {}),
          ...(body.isActive !== undefined ? { is_active: body.isActive } : {}),
          // Role change or deactivation: every existing access token for this user stops working now.
          ...(roleChanges || deactivates ? { token_version: sql<number>`token_version + 1` } : {}),
        })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      if (roleChanges || deactivates) await revokeAllSessions(trx, tenant.id, params.id);

      const after = (await getUser(trx, tenant.id, params.id))!;
      await ctx.audit({
        action: 'user.update',
        entityType: 'app_user',
        entityId: params.id,
        before: present(before),
        after: present(after),
      });
      return { user: present(after) };
    },
  }),

  route({
    method: 'POST',
    url: '/api/users/:id/resend-invite',
    auth: 'user',
    permission: 'users.manage',
    params: idParams,
    idOf: 'app_user',
    async handler(ctx) {
      const { trx, tenant, params, deps } = ctx;
      const u = await getUser(trx, tenant.id, params.id);
      if (!u) throw notFound();
      if (u.email_verified_at || !u.is_active)
        throw badRequest('This user has already accepted the invite or is inactive.');
      const { mail } = await createInvite(
        trx,
        deps.config,
        { tenantId: tenant.id, subdomain: tenant.subdomain, companyName: tenant.companyName },
        { id: u.id, email: u.email, fullName: u.full_name },
      );
      await ctx.audit({ action: 'user.invite_resend', entityType: 'app_user', entityId: u.id });
      ctx.afterCommit(() => deps.mailer.send(mail));
      return { ok: true };
    },
  }),
];
