// Items (Phase 2, step 3): attributes (inherited from the category tree), unit conversions, per-store reorder
// levels and customer-group prices. NO cost here: cost comes from purchase batches (D-21, D-30).
// Items are never hard-deleted (no DELETE grant): deactivate.
import { sql, type TenantTx } from '@ezitrd/db';
import { createItemBody, listQuery, updateItemBody, uuid } from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, conflict, notFound, uniqueOr409 } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { ancestorChain, effectiveAttributes, fromStored, toStored } from '../services/attributes';
import { defined, likePattern } from '../services/list';

const idParams = z.object({ id: uuid });
const itemListQuery = listQuery.extend({
  categoryId: uuid.optional(),
  /** With categoryId: also items in its sub-categories (default true). */
  includeSubcategories: z.enum(['true', 'false']).optional(),
});
const SKU_CLASH = 'Another item already uses this SKU or barcode.';

type CreateItem = z.infer<typeof createItemBody>;
type UpdateItem = z.infer<typeof updateItemBody>;

export async function taxEnabled(trx: TenantTx, tenantId: string): Promise<boolean> {
  const t = await trx
    .selectFrom('tenant')
    .select('tax_enabled')
    .where('id', '=', tenantId)
    .executeTakeFirst();
  return t?.tax_enabled === true;
}

/** Ids from `ids` that exist in `table` for this tenant. */
async function existing(
  trx: TenantTx,
  table: 'unit_of_measure' | 'store' | 'customer_group',
  tenantId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await trx
    .selectFrom(table)
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', ids)
    .execute();
  return new Set(rows.map((r) => r.id));
}

function noDuplicates(ids: string[], what: string) {
  if (new Set(ids).size !== ids.length) throw badRequest(`The same ${what} is listed twice.`);
}

export async function getItem(trx: TenantTx, tenantId: string, id: string) {
  const it = await trx
    .selectFrom('item as i')
    .innerJoin('unit_of_measure as u', (j) =>
      j.onRef('u.id', '=', 'i.base_uom_id').onRef('u.tenant_id', '=', 'i.tenant_id'),
    )
    .leftJoin('tax_rate as t', (j) =>
      j.onRef('t.id', '=', 'i.tax_rate_id').onRef('t.tenant_id', '=', 'i.tenant_id'),
    )
    .select([
      'i.id',
      'i.sku',
      'i.name',
      'i.description',
      'i.category_id',
      'i.base_uom_id',
      'i.default_sale_price',
      'i.tax_rate_id',
      'i.barcode',
      'i.is_active',
      'i.created_at',
      'i.updated_at',
      'u.code as uom_code',
      'u.name as uom_name',
      't.name as tax_name',
      't.rate_pct as tax_rate_pct',
    ])
    .where('i.tenant_id', '=', tenantId)
    .where('i.id', '=', id)
    .executeTakeFirst();
  if (!it) return null;

  const chain = await ancestorChain(trx, tenantId, it.category_id);
  const defs = await effectiveAttributes(trx, tenantId, it.category_id);
  const stored = await trx
    .selectFrom('item_attribute_value')
    .select(['attribute_id', 'value_text', 'value_number', 'value_bool', 'value_date'])
    .where('tenant_id', '=', tenantId)
    .where('item_id', '=', id)
    .execute();
  const byAttr = new Map(stored.map((s) => [s.attribute_id, s]));
  const conversions = await trx
    .selectFrom('item_uom_conversion as c')
    .innerJoin('unit_of_measure as u', (j) =>
      j.onRef('u.id', '=', 'c.uom_id').onRef('u.tenant_id', '=', 'c.tenant_id'),
    )
    .select(['c.uom_id', 'c.factor_to_base', 'u.code', 'u.name'])
    .where('c.tenant_id', '=', tenantId)
    .where('c.item_id', '=', id)
    .orderBy('u.code')
    .execute();
  const reorder = await trx
    .selectFrom('item_store_reorder as r')
    .innerJoin('store as s', (j) =>
      j.onRef('s.id', '=', 'r.store_id').onRef('s.tenant_id', '=', 'r.tenant_id'),
    )
    .select(['r.store_id', 'r.min_qty', 'r.reorder_qty', 's.name'])
    .where('r.tenant_id', '=', tenantId)
    .where('r.item_id', '=', id)
    .orderBy('s.name')
    .execute();
  const groupPrices = await trx
    .selectFrom('customer_group_price as p')
    .innerJoin('customer_group as g', (j) =>
      j.onRef('g.id', '=', 'p.group_id').onRef('g.tenant_id', '=', 'p.tenant_id'),
    )
    .select(['p.group_id', 'p.price', 'g.name'])
    .where('p.tenant_id', '=', tenantId)
    .where('p.item_id', '=', id)
    .orderBy('g.name')
    .execute();

  return {
    id: it.id,
    sku: it.sku,
    name: it.name,
    description: it.description,
    category: { id: it.category_id, path: [...chain].reverse().map((c) => ({ id: c.id, name: c.name })) },
    baseUom: { id: it.base_uom_id, code: it.uom_code, name: it.uom_name },
    defaultSalePrice: it.default_sale_price,
    taxRate: it.tax_rate_id ? { id: it.tax_rate_id, name: it.tax_name, ratePct: it.tax_rate_pct } : null,
    barcode: it.barcode,
    isActive: it.is_active,
    createdAt: it.created_at,
    updatedAt: it.updated_at,
    // Only the attributes the CURRENT category tree defines. Values kept from an earlier category are hidden
    // here, on every screen, report and export (D-86); moving back shows them again.
    attributes: defs.map((d) => {
      const s = byAttr.get(d.id);
      return { ...d, value: s ? fromStored(d, s) : null };
    }),
    conversions: conversions.map((c) => ({
      uom: { id: c.uom_id, code: c.code, name: c.name },
      factor: c.factor_to_base,
    })),
    reorder: reorder.map((r) => ({
      store: { id: r.store_id, name: r.name },
      minQty: r.min_qty,
      reorderQty: r.reorder_qty,
    })),
    groupPrices: groupPrices.map((g) => ({ group: { id: g.group_id, name: g.name }, price: g.price })),
  };
}

export type ItemView = NonNullable<Awaited<ReturnType<typeof getItem>>>;

/**
 * Creates or updates an item and everything attached to it, in the caller's transaction.
 * Throws 400/409 with a readable message on any problem (the whole request then rolls back).
 * Used by the item routes and by the CSV import.
 */
export async function saveItem(
  trx: TenantTx,
  tenantId: string,
  input: CreateItem | UpdateItem,
  existingId: string | null,
): Promise<string> {
  const before = existingId
    ? await trx
        .selectFrom('item')
        .select(['id', 'category_id', 'base_uom_id'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', existingId)
        .executeTakeFirst()
    : null;
  if (existingId && !before) throw notFound();

  const categoryId = input.categoryId ?? before!.category_id;
  const baseUomId = input.baseUomId ?? before!.base_uom_id;

  if (input.categoryId !== undefined && input.categoryId !== before?.category_id) {
    const c = await trx
      .selectFrom('category')
      .select(['id', 'is_active'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', input.categoryId)
      .executeTakeFirst();
    if (!c) throw badRequest('Unknown category');
    if (!c.is_active) throw badRequest('This category is inactive. Choose an active category.');
  }
  if (input.baseUomId !== undefined && input.baseUomId !== before?.base_uom_id) {
    if ((await existing(trx, 'unit_of_measure', tenantId, [input.baseUomId])).size === 0)
      throw badRequest('Unknown unit of measure');
    if (before) {
      // Quantities already in the ledger are in the old base unit; changing it would silently rescale them.
      const moved = await trx
        .selectFrom('stock_movement')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('item_id', '=', before.id)
        .executeTakeFirst();
      if (moved) throw conflict('This item already has stock movements, so its base unit cannot change.');
    }
  }
  if (input.taxRateId) {
    if (!(await taxEnabled(trx, tenantId))) throw badRequest('Taxes are turned off in Settings.');
    const t = await trx
      .selectFrom('tax_rate')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', input.taxRateId)
      .where('is_active', '=', true)
      .executeTakeFirst();
    if (!t) throw badRequest('Unknown tax rate');
  }

  const columns = defined({
    sku: input.sku,
    name: input.name,
    description: input.description,
    category_id: input.categoryId,
    base_uom_id: input.baseUomId,
    default_sale_price: input.defaultSalePrice,
    tax_rate_id: input.taxRateId,
    barcode: input.barcode,
    is_active: input.isActive,
  });
  let itemId: string;
  if (!before) {
    const c = input as CreateItem;
    const row = await uniqueOr409(
      trx
        .insertInto('item')
        .values({
          ...columns,
          tenant_id: tenantId,
          sku: c.sku,
          name: c.name,
          category_id: c.categoryId,
          base_uom_id: c.baseUomId,
        })
        .returning('id')
        .executeTakeFirstOrThrow(),
      SKU_CLASH,
    );
    itemId = row.id;
  } else {
    itemId = before.id;
    if (Object.keys(columns).length > 0)
      await uniqueOr409(
        trx
          .updateTable('item')
          .set(columns)
          .where('tenant_id', '=', tenantId)
          .where('id', '=', itemId)
          .execute(),
        SKU_CLASH,
      );
  }

  // ---- attribute values (merge; null or "" removes) ----
  const defs = await effectiveAttributes(trx, tenantId, categoryId);
  const defById = new Map(defs.map((d) => [d.id, d]));
  const attrErrors: Record<string, string> = {};
  for (const [attrId, raw] of Object.entries(input.attributes ?? {})) {
    const def = defById.get(attrId);
    if (!def) {
      attrErrors[attrId] = "This attribute does not belong to the item's category.";
      continue;
    }
    const conv = raw === null ? ({ ok: true, value: null } as const) : toStored(def, raw);
    if (!conv.ok) {
      attrErrors[attrId] = conv.error;
      continue;
    }
    if (conv.value === null) {
      await trx
        .deleteFrom('item_attribute_value')
        .where('tenant_id', '=', tenantId)
        .where('item_id', '=', itemId)
        .where('attribute_id', '=', attrId)
        .execute();
    } else {
      const value = conv.value;
      await trx
        .insertInto('item_attribute_value')
        .values({ tenant_id: tenantId, item_id: itemId, attribute_id: attrId, ...value })
        .onConflict((oc) => oc.columns(['tenant_id', 'item_id', 'attribute_id']).doUpdateSet(value))
        .execute();
    }
  }
  if (Object.keys(attrErrors).length > 0)
    throw badRequest(Object.values(attrErrors).join(' '), { attributes: attrErrors });

  // Required attributes of the (new) category must have a value, also after a category move.
  const have = new Set(
    (
      await trx
        .selectFrom('item_attribute_value')
        .select('attribute_id')
        .where('tenant_id', '=', tenantId)
        .where('item_id', '=', itemId)
        .execute()
    ).map((r) => r.attribute_id),
  );
  const missing = defs.filter((d) => d.isRequired && !have.has(d.id));
  if (missing.length > 0)
    throw badRequest(`Required: ${missing.map((d) => d.name).join(', ')}.`, {
      attributes: Object.fromEntries(missing.map((d) => [d.id, `${d.name} is required.`])),
    });

  // ---- unit conversions (replace) ----
  if (input.conversions !== undefined) {
    const ids = input.conversions.map((c) => c.uomId);
    noDuplicates(ids, 'unit');
    if (ids.includes(baseUomId)) throw badRequest('The base unit cannot also be an alternative unit.');
    if ((await existing(trx, 'unit_of_measure', tenantId, ids)).size !== ids.length)
      throw badRequest('Unknown unit of measure');
    await trx
      .deleteFrom('item_uom_conversion')
      .where('tenant_id', '=', tenantId)
      .where('item_id', '=', itemId)
      .execute();
    for (const c of input.conversions)
      await trx
        .insertInto('item_uom_conversion')
        .values({ tenant_id: tenantId, item_id: itemId, uom_id: c.uomId, factor_to_base: c.factor })
        .execute();
  } else if (input.baseUomId !== undefined) {
    const clash = await trx
      .selectFrom('item_uom_conversion')
      .select('uom_id')
      .where('tenant_id', '=', tenantId)
      .where('item_id', '=', itemId)
      .where('uom_id', '=', baseUomId)
      .executeTakeFirst();
    if (clash) throw badRequest('The base unit cannot also be an alternative unit.');
  }

  // ---- reorder levels per store (replace) ----
  if (input.reorder !== undefined) {
    const ids = input.reorder.map((r) => r.storeId);
    noDuplicates(ids, 'store');
    if ((await existing(trx, 'store', tenantId, ids)).size !== ids.length) throw badRequest('Unknown store');
    await trx
      .deleteFrom('item_store_reorder')
      .where('tenant_id', '=', tenantId)
      .where('item_id', '=', itemId)
      .execute();
    for (const r of input.reorder)
      await trx
        .insertInto('item_store_reorder')
        .values({
          tenant_id: tenantId,
          item_id: itemId,
          store_id: r.storeId,
          min_qty: r.minQty,
          reorder_qty: r.reorderQty ?? null,
        })
        .execute();
  }

  // ---- customer-group prices (replace) ----
  if (input.groupPrices !== undefined) {
    const ids = input.groupPrices.map((g) => g.groupId);
    noDuplicates(ids, 'customer group');
    if ((await existing(trx, 'customer_group', tenantId, ids)).size !== ids.length)
      throw badRequest('Unknown customer group');
    await trx
      .deleteFrom('customer_group_price')
      .where('tenant_id', '=', tenantId)
      .where('item_id', '=', itemId)
      .execute();
    for (const g of input.groupPrices)
      await trx
        .insertInto('customer_group_price')
        .values({ tenant_id: tenantId, group_id: g.groupId, item_id: itemId, price: g.price })
        .execute();
  }

  return itemId;
}

export const itemRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/items',
    auth: 'user',
    permission: 'items.view',
    query: itemListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('item as i')
        .innerJoin('category as c', (j) =>
          j.onRef('c.id', '=', 'i.category_id').onRef('c.tenant_id', '=', 'i.tenant_id'),
        )
        .innerJoin('unit_of_measure as u', (j) =>
          j.onRef('u.id', '=', 'i.base_uom_id').onRef('u.tenant_id', '=', 'i.tenant_id'),
        )
        .where('i.tenant_id', '=', tenant.id);
      if (query.includeInactive !== 'true') q = q.where('i.is_active', '=', true);
      if (query.q) {
        const p = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([
            eb(sql`lower(i.name)`, 'like', p),
            eb(sql`lower(i.sku)`, 'like', p),
            eb(sql`lower(i.barcode)`, 'like', p),
          ]),
        );
      }
      if (query.categoryId) {
        if (query.includeSubcategories === 'false') q = q.where('i.category_id', '=', query.categoryId);
        else {
          const { rows } = await sql<{ id: string }>`
            WITH RECURSIVE sub AS (
              SELECT id FROM category WHERE tenant_id = ${tenant.id} AND id = ${query.categoryId}
              UNION ALL
              SELECT c.id FROM category c JOIN sub ON c.parent_id = sub.id AND c.tenant_id = ${tenant.id}
            ) SELECT id FROM sub`.execute(trx);
          const ids = rows.map((r) => r.id);
          if (ids.length === 0) return { items: [], total: 0 };
          q = q.where('i.category_id', 'in', ids);
        }
      }
      const total = await q.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
      const rows = await q
        .select([
          'i.id',
          'i.sku',
          'i.name',
          'i.default_sale_price',
          'i.is_active',
          'c.id as category_id',
          'c.name as category_name',
          'u.code as uom_code',
        ])
        .orderBy(sql`lower(i.name)`)
        .orderBy('i.id')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        items: rows.map((r) => ({
          id: r.id,
          sku: r.sku,
          name: r.name,
          category: { id: r.category_id, name: r.category_name },
          baseUomCode: r.uom_code,
          defaultSalePrice: r.default_sale_price,
          isActive: r.is_active,
        })),
        total: Number(total.n),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/items/:id',
    auth: 'user',
    permission: 'items.view',
    params: idParams,
    idOf: 'item',
    async handler({ trx, tenant, params }) {
      const it = await getItem(trx, tenant.id, params.id);
      if (!it) throw notFound();
      return { item: it };
    },
  }),

  route({
    method: 'POST',
    url: '/api/items',
    auth: 'user',
    permission: 'items.manage',
    body: createItemBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const id = await saveItem(trx, tenant.id, body, null);
      const it = (await getItem(trx, tenant.id, id))!;
      await ctx.audit({ action: 'item.create', entityType: 'item', entityId: id, after: it });
      ctx.reply.code(201);
      return { item: it };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/items/:id',
    auth: 'user',
    permission: 'items.manage',
    params: idParams,
    body: updateItemBody,
    idOf: 'item',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getItem(trx, tenant.id, params.id);
      if (!before) throw notFound();
      await saveItem(trx, tenant.id, body, params.id);
      const after = (await getItem(trx, tenant.id, params.id))!;
      await ctx.audit({ action: 'item.update', entityType: 'item', entityId: params.id, before, after });
      return { item: after };
    },
  }),
];
