// Category tree (unlimited depth) and attribute definitions inherited down the tree (D-20).
// Categories are never deleted (no DELETE grant): deactivate. Attributes may be deleted only while no item
// holds a value for them (including values hidden by D-86).
import { sql, type TenantTx } from '@ezitrd/db';
import {
  createAttributeBody,
  createCategoryBody,
  updateAttributeBody,
  updateCategoryBody,
  uuid,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, conflict, notFound, uniqueOr409 } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import {
  ancestorChain,
  assertAttributeNameFree,
  assertMoveKeepsNamesUnique,
  effectiveAttributes,
} from '../services/attributes';
import { defined } from '../services/list';

const idParams = z.object({ id: uuid });
const SIBLING_CLASH = 'A category with this name already exists at this level.';

async function getCategory(trx: TenantTx, tenantId: string, id: string) {
  const c = await trx
    .selectFrom('category')
    .select(['id', 'parent_id', 'name', 'sort_order', 'is_active'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return c ?? null;
}

const presentCategory = (c: NonNullable<Awaited<ReturnType<typeof getCategory>>>) => ({
  id: c.id,
  parentId: c.parent_id,
  name: c.name,
  sortOrder: c.sort_order,
  isActive: c.is_active,
});

async function getAttribute(trx: TenantTx, tenantId: string, id: string) {
  const a = await trx
    .selectFrom('attribute_definition')
    .select(['id', 'category_id', 'name', 'data_type', 'options', 'is_required', 'sort_order'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return a ?? null;
}

const presentAttribute = (a: NonNullable<Awaited<ReturnType<typeof getAttribute>>>) => ({
  id: a.id,
  categoryId: a.category_id,
  name: a.name,
  dataType: a.data_type,
  options: a.options as string[] | null,
  isRequired: a.is_required,
  sortOrder: a.sort_order,
});

async function assertParent(trx: TenantTx, tenantId: string, parentId: string | null | undefined) {
  if (!parentId) return;
  const p = await getCategory(trx, tenantId, parentId);
  if (!p) throw badRequest('Unknown parent category');
}

export const categoryRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/categories',
    auth: 'user',
    permission: 'items.view',
    async handler({ trx, tenant }) {
      // Flat list; the web app builds the tree from parentId. Counts help the UI ("Screen (12)").
      const { rows } = await sql<{
        id: string;
        parent_id: string | null;
        name: string;
        sort_order: number;
        is_active: boolean;
        item_count: number;
        attribute_count: number;
      }>`
        SELECT c.id, c.parent_id, c.name, c.sort_order, c.is_active,
          (SELECT count(*)::int FROM item i WHERE i.tenant_id = c.tenant_id AND i.category_id = c.id) AS item_count,
          (SELECT count(*)::int FROM attribute_definition a
             WHERE a.tenant_id = c.tenant_id AND a.category_id = c.id) AS attribute_count
        FROM category c
        WHERE c.tenant_id = ${tenant.id}
        ORDER BY c.sort_order, lower(c.name)`.execute(trx);
      return {
        categories: rows.map((r) => ({
          id: r.id,
          parentId: r.parent_id,
          name: r.name,
          sortOrder: r.sort_order,
          isActive: r.is_active,
          itemCount: r.item_count,
          attributeCount: r.attribute_count,
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/categories/:id',
    auth: 'user',
    permission: 'items.view',
    params: idParams,
    idOf: 'category',
    async handler({ trx, tenant, params }) {
      const c = await getCategory(trx, tenant.id, params.id);
      if (!c) throw notFound();
      const chain = await ancestorChain(trx, tenant.id, c.id);
      return {
        category: presentCategory(c),
        /** Root first, e.g. Electronics > Mobile > Screen. */
        path: [...chain].reverse().map((x) => ({ id: x.id, name: x.name })),
        /** Own and inherited attributes, with the category each is defined in. */
        attributes: await effectiveAttributes(trx, tenant.id, c.id),
      };
    },
  }),

  route({
    method: 'POST',
    url: '/api/categories',
    auth: 'user',
    permission: 'categories.manage',
    body: createCategoryBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      await assertParent(trx, tenant.id, body.parentId);
      const created = await uniqueOr409(
        trx
          .insertInto('category')
          .values({
            tenant_id: tenant.id,
            parent_id: body.parentId ?? null,
            name: body.name,
            sort_order: body.sortOrder ?? 0,
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
        SIBLING_CLASH,
      );
      const c = presentCategory((await getCategory(trx, tenant.id, created.id))!);
      await ctx.audit({ action: 'category.create', entityType: 'category', entityId: c.id, after: c });
      ctx.reply.code(201);
      return { category: c };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/categories/:id',
    auth: 'user',
    permission: 'categories.manage',
    params: idParams,
    body: updateCategoryBody,
    idOf: 'category',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getCategory(trx, tenant.id, params.id);
      if (!before) throw notFound();
      const moves = body.parentId !== undefined && body.parentId !== before.parent_id;
      if (moves && body.parentId) {
        await sql`SELECT pg_advisory_xact_lock(hashtext('attr-names:' || ${tenant.id}))`.execute(trx);
        await assertParent(trx, tenant.id, body.parentId);
        // Rejects moving under itself/its own sub-category, and attribute-name clashes on the new path.
        // (The DB trigger category_no_cycle is the backstop for the cycle rule.)
        await assertMoveKeepsNamesUnique(trx, tenant.id, params.id, body.parentId);
      }
      const set = defined({
        name: body.name,
        parent_id: moves ? body.parentId : undefined,
        sort_order: body.sortOrder,
        is_active: body.isActive,
      });
      if (Object.keys(set).length > 0)
        await uniqueOr409(
          trx
            .updateTable('category')
            .set(set)
            .where('tenant_id', '=', tenant.id)
            .where('id', '=', params.id)
            .execute(),
          SIBLING_CLASH,
        );
      // Moving a category changes which attributes its items inherit. Values for attributes they no longer
      // have are kept but hidden, exactly like moving an item (D-86).
      const after = presentCategory((await getCategory(trx, tenant.id, params.id))!);
      await ctx.audit({
        action: 'category.update',
        entityType: 'category',
        entityId: params.id,
        before: presentCategory(before),
        after,
      });
      return { category: after };
    },
  }),

  // ---- Attribute definitions ----
  route({
    method: 'POST',
    url: '/api/categories/:id/attributes',
    auth: 'user',
    permission: 'categories.manage',
    params: idParams,
    body: createAttributeBody,
    idOf: 'category',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const c = await getCategory(trx, tenant.id, params.id);
      if (!c) throw notFound();
      // Lock the tree's attribute rows for this tenant so two concurrent creates cannot both pass the name check.
      await sql`SELECT pg_advisory_xact_lock(hashtext('attr-names:' || ${tenant.id}))`.execute(trx);
      await assertAttributeNameFree(trx, tenant.id, c.id, body.name);
      const created = await trx
        .insertInto('attribute_definition')
        .values({
          tenant_id: tenant.id,
          category_id: c.id,
          name: body.name,
          data_type: body.dataType,
          options: body.options ? JSON.stringify(body.options) : null,
          is_required: body.isRequired ?? false,
          sort_order: body.sortOrder ?? 0,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const a = presentAttribute((await getAttribute(trx, tenant.id, created.id))!);
      await ctx.audit({
        action: 'attribute.create',
        entityType: 'attribute_definition',
        entityId: a.id,
        after: a,
      });
      ctx.reply.code(201);
      return { attribute: a };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/attributes/:id',
    auth: 'user',
    permission: 'categories.manage',
    params: idParams,
    body: updateAttributeBody,
    idOf: 'attribute_definition',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getAttribute(trx, tenant.id, params.id);
      if (!before) throw notFound();
      if (body.options && before.data_type !== 'select')
        throw badRequest('Only "select" attributes have options.');
      if (body.name && body.name.toLowerCase() !== before.name.toLowerCase()) {
        await sql`SELECT pg_advisory_xact_lock(hashtext('attr-names:' || ${tenant.id}))`.execute(trx);
        await assertAttributeNameFree(trx, tenant.id, before.category_id, body.name, before.id);
      }
      // Removing a select option does not change existing item values; they keep the old text.
      const set = defined({
        name: body.name,
        options: body.options ? JSON.stringify(body.options) : undefined,
        is_required: body.isRequired,
        sort_order: body.sortOrder,
      });
      if (Object.keys(set).length > 0)
        await trx
          .updateTable('attribute_definition')
          .set(set)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      const after = presentAttribute((await getAttribute(trx, tenant.id, params.id))!);
      await ctx.audit({
        action: 'attribute.update',
        entityType: 'attribute_definition',
        entityId: params.id,
        before: presentAttribute(before),
        after,
      });
      return { attribute: after };
    },
  }),

  route({
    method: 'DELETE',
    url: '/api/attributes/:id',
    auth: 'user',
    permission: 'categories.manage',
    params: idParams,
    idOf: 'attribute_definition',
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      const before = await getAttribute(trx, tenant.id, params.id);
      if (!before) throw notFound();
      const used = await trx
        .selectFrom('item_attribute_value')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('tenant_id', '=', tenant.id)
        .where('attribute_id', '=', params.id)
        .executeTakeFirstOrThrow();
      if (used.n !== '0')
        throw conflict(
          `${used.n} item(s) have a value for "${before.name}". Clear those values first, or keep the attribute.`,
        );
      await trx
        .deleteFrom('attribute_definition')
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      await ctx.audit({
        action: 'attribute.delete',
        entityType: 'attribute_definition',
        entityId: params.id,
        before: presentAttribute(before),
      });
      return undefined;
    },
  }),
];
