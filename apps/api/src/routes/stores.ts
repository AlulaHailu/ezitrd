// Stores and units of measure (Phase 2, step 1). Neither is ever hard-deleted (no DELETE grant):
// stores are deactivated; units are only created and renamed.
import { sql, type TenantTx } from '@ezitrd/db';
import {
  createStoreBody,
  createUomBody,
  listQuery,
  updateStoreBody,
  updateUomBody,
  uuid,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, conflict, notFound, uniqueOr409 } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { defined, likePattern } from '../services/list';

const idParams = z.object({ id: uuid });

async function getStore(trx: TenantTx, tenantId: string, id: string) {
  const s = await trx
    .selectFrom('store as s')
    .leftJoin('app_user as u', (j) =>
      j.onRef('u.id', '=', 's.responsible_user_id').onRef('u.tenant_id', '=', 's.tenant_id'),
    )
    .select(['s.id', 's.code', 's.name', 's.location', 's.is_active', 's.created_at', 'u.id as user_id'])
    .select('u.full_name as user_name')
    .where('s.tenant_id', '=', tenantId)
    .where('s.id', '=', id)
    .executeTakeFirst();
  return s ?? null;
}

function presentStore(s: NonNullable<Awaited<ReturnType<typeof getStore>>>) {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    location: s.location,
    responsibleUser: s.user_id ? { id: s.user_id, fullName: s.user_name } : null,
    isActive: s.is_active,
    createdAt: s.created_at,
  };
}

async function assertUser(trx: TenantTx, tenantId: string, userId: string | null | undefined) {
  if (!userId) return;
  const u = await trx
    .selectFrom('app_user')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!u) throw badRequest('Unknown user');
}

export const storeRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/stores',
    auth: 'user',
    permission: 'stores.view',
    query: listQuery,
    async handler({ trx, tenant, query }) {
      let q = trx.selectFrom('store').select('id').where('tenant_id', '=', tenant.id);
      if (query.includeInactive !== 'true') q = q.where('is_active', '=', true);
      if (query.q) {
        const p = likePattern(query.q);
        q = q.where((eb) => eb.or([eb(sql`lower(name)`, 'like', p), eb(sql`lower(code)`, 'like', p)]));
      }
      const ids = await q.orderBy('name').limit(query.limit).offset(query.offset).execute();
      const stores = [];
      for (const { id } of ids) stores.push(presentStore((await getStore(trx, tenant.id, id))!));
      return { stores };
    },
  }),

  route({
    method: 'GET',
    url: '/api/stores/:id',
    auth: 'user',
    permission: 'stores.view',
    params: idParams,
    idOf: 'store',
    async handler({ trx, tenant, params }) {
      const s = await getStore(trx, tenant.id, params.id);
      if (!s) throw notFound();
      return { store: presentStore(s) };
    },
  }),

  route({
    method: 'POST',
    url: '/api/stores',
    auth: 'user',
    permission: 'stores.manage',
    body: createStoreBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      await assertUser(trx, tenant.id, body.responsibleUserId);
      const created = await uniqueOr409(
        trx
          .insertInto('store')
          .values({
            tenant_id: tenant.id,
            code: body.code,
            name: body.name,
            location: body.location ?? null,
            responsible_user_id: body.responsibleUserId ?? null,
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
        'A store with this code already exists.',
      );
      const s = presentStore((await getStore(trx, tenant.id, created.id))!);
      await ctx.audit({ action: 'store.create', entityType: 'store', entityId: s.id, after: s });
      ctx.reply.code(201);
      return { store: s };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/stores/:id',
    auth: 'user',
    permission: 'stores.manage',
    params: idParams,
    body: updateStoreBody,
    idOf: 'store',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getStore(trx, tenant.id, params.id);
      if (!before) throw notFound();
      await assertUser(trx, tenant.id, body.responsibleUserId);

      if (body.isActive === false && before.is_active) {
        // Lock the active stores so two concurrent deactivations cannot both pass this check.
        const { rows } = await sql<{ id: string }>`
          SELECT id FROM store WHERE tenant_id = ${tenant.id} AND is_active ORDER BY id FOR UPDATE`.execute(
          trx,
        );
        if (!rows.some((r) => r.id !== params.id))
          throw conflict('A workspace must keep at least one active store.');
        const stock = await trx
          .selectFrom('stock_balance')
          .select('batch_id')
          .where('tenant_id', '=', tenant.id)
          .where('store_id', '=', params.id)
          .where('qty_on_hand', '>', '0')
          .executeTakeFirst();
        if (stock) throw conflict('This store still holds stock. Transfer or adjust it to zero first.');
      }

      const set = defined({
        code: body.code,
        name: body.name,
        location: body.location,
        responsible_user_id: body.responsibleUserId,
        is_active: body.isActive,
      });
      if (Object.keys(set).length > 0)
        await uniqueOr409(
          trx
            .updateTable('store')
            .set(set)
            .where('tenant_id', '=', tenant.id)
            .where('id', '=', params.id)
            .execute(),
          'A store with this code already exists.',
        );
      const after = presentStore((await getStore(trx, tenant.id, params.id))!);
      await ctx.audit({
        action: 'store.update',
        entityType: 'store',
        entityId: params.id,
        before: presentStore(before),
        after,
      });
      return { store: after };
    },
  }),

  // ---- Units of measure ----
  route({
    method: 'GET',
    url: '/api/units',
    auth: 'user',
    permission: 'items.view',
    async handler({ trx, tenant }) {
      const units = await trx
        .selectFrom('unit_of_measure')
        .select(['id', 'code', 'name'])
        .where('tenant_id', '=', tenant.id)
        .orderBy('code')
        .execute();
      return { units };
    },
  }),

  route({
    method: 'POST',
    url: '/api/units',
    auth: 'user',
    permission: 'items.manage',
    body: createUomBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const unit = await uniqueOr409(
        trx
          .insertInto('unit_of_measure')
          .values({ tenant_id: tenant.id, code: body.code, name: body.name })
          .returning(['id', 'code', 'name'])
          .executeTakeFirstOrThrow(),
        'A unit with this code already exists.',
      );
      await ctx.audit({
        action: 'unit.create',
        entityType: 'unit_of_measure',
        entityId: unit.id,
        after: unit,
      });
      ctx.reply.code(201);
      return { unit };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/units/:id',
    auth: 'user',
    permission: 'items.manage',
    params: idParams,
    body: updateUomBody,
    idOf: 'unit_of_measure',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const get = () =>
        trx
          .selectFrom('unit_of_measure')
          .select(['id', 'code', 'name'])
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .executeTakeFirst();
      const before = await get();
      if (!before) throw notFound();
      const set = defined({ code: body.code, name: body.name });
      if (Object.keys(set).length > 0)
        await uniqueOr409(
          trx
            .updateTable('unit_of_measure')
            .set(set)
            .where('tenant_id', '=', tenant.id)
            .where('id', '=', params.id)
            .execute(),
          'A unit with this code already exists.',
        );
      const unit = (await get())!;
      await ctx.audit({
        action: 'unit.update',
        entityType: 'unit_of_measure',
        entityId: unit.id,
        before,
        after: unit,
      });
      return { unit };
    },
  }),
];
