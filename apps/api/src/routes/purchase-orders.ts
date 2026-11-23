// Purchase orders (Phase 3). An order has NO stock effect (CLAUDE.md "Stock"); only a posted purchase
// receives goods. Status: draft -> sent -> partially_received -> received, or closed short / cancelled.
// The number (PO-0001) is given when the draft is made; orders are not part of the gapless e-invoice series.
import { sql, type TenantTx } from '@ezitrd/db';
import { closePurchaseOrder } from '@ezitrd/stock-engine';
import {
  createPurchaseOrderBody,
  dec,
  docListQuery,
  qty,
  updatePurchaseOrderBody,
  uuid,
  type CreatePurchaseOrderBody,
} from '@ezitrd/shared';
import { z } from 'zod';
import { conflict, notFound } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { assertRefs, engineCtx, itemsOf, lockDraft, namesOf, nextDocNumber } from '../services/documents';
import { likePattern } from '../services/list';

const idParams = z.object({ id: uuid });
const EDITABLE = ['draft', 'sent'] as const;

export async function getPurchaseOrder(trx: TenantTx, tenantId: string, id: string) {
  const o = await trx
    .selectFrom('purchase_order')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!o) return null;
  const lines = await trx
    .selectFrom('purchase_order_line')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('order_id', '=', id)
    .orderBy('line_no')
    .orderBy('id')
    .execute();
  const vendors = await namesOf(trx, tenantId, 'vendor', [o.vendor_id]);
  const stores = await namesOf(trx, tenantId, 'store', [o.deliver_to_store_id]);
  const items = await itemsOf(
    trx,
    tenantId,
    lines.map((l) => l.item_id),
  );
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    vendor: { id: o.vendor_id, name: vendors.get(o.vendor_id) ?? '' },
    orderDate: o.order_date,
    expectedDeliveryDate: o.expected_delivery_date,
    deliverToStore: o.deliver_to_store_id
      ? { id: o.deliver_to_store_id, name: stores.get(o.deliver_to_store_id) ?? '' }
      : null,
    currency: o.currency,
    exchangeRate: o.exchange_rate,
    note: o.note,
    createdAt: o.created_at,
    lines: lines.map((l) => ({
      id: l.id,
      item: { id: l.item_id, ...(items.get(l.item_id) ?? { sku: '', name: '' }) },
      qtyOrdered: l.qty_ordered,
      qtyReceived: l.qty_received,
      qtyRemaining: qty(dec(l.qty_ordered).minus(l.qty_received).clampedTo(0, Infinity)),
      unitPrice: l.unit_price,
    })),
  };
}

async function writeLines(
  trx: TenantTx,
  tenantId: string,
  orderId: string,
  lines: CreatePurchaseOrderBody['lines'],
) {
  // A draft purchase that points at these order lines would lose its link: refuse instead.
  const used = await trx
    .selectFrom('purchase_line as pl')
    .innerJoin('purchase_order_line as ol', (j) =>
      j.onRef('ol.tenant_id', '=', 'pl.tenant_id').onRef('ol.id', '=', 'pl.order_line_id'),
    )
    .select('pl.id')
    .where('pl.tenant_id', '=', tenantId)
    .where('ol.order_id', '=', orderId)
    .executeTakeFirst();
  if (used) throw conflict('A purchase already uses this order. Change or discard that purchase first.');
  await trx
    .deleteFrom('purchase_order_line')
    .where('tenant_id', '=', tenantId)
    .where('order_id', '=', orderId)
    .execute();
  for (const [i, l] of lines.entries()) {
    await trx
      .insertInto('purchase_order_line')
      .values({
        tenant_id: tenantId,
        order_id: orderId,
        item_id: l.itemId,
        qty_ordered: l.qty,
        unit_price: l.unitPrice,
        line_no: i + 1,
      })
      .execute();
  }
}

export const purchaseOrderRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/purchase-orders',
    auth: 'user',
    permission: 'orders.view',
    query: docListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('purchase_order as o')
        .innerJoin('vendor as v', (j) =>
          j.onRef('v.tenant_id', '=', 'o.tenant_id').onRef('v.id', '=', 'o.vendor_id'),
        )
        .where('o.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('o.status', '=', query.status);
      if (query.q) {
        const p = likePattern(query.q);
        q = q.where((eb) => eb.or([eb(sql`lower(o.number)`, 'like', p), eb(sql`lower(v.name)`, 'like', p)]));
      }
      const rows = await q
        .select(['o.id', 'o.number', 'o.status', 'o.order_date', 'o.expected_delivery_date', 'o.currency'])
        .select(['v.id as vendor_id', 'v.name as vendor_name'])
        .select(
          sql<string>`(SELECT coalesce(sum(l.qty_ordered), 0) FROM purchase_order_line l
                        WHERE l.tenant_id = o.tenant_id AND l.order_id = o.id)`.as('qty_ordered'),
        )
        .select(
          sql<string>`(SELECT coalesce(sum(l.qty_received), 0) FROM purchase_order_line l
                        WHERE l.tenant_id = o.tenant_id AND l.order_id = o.id)`.as('qty_received'),
        )
        .orderBy('o.order_date', 'desc')
        .orderBy('o.number', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        orders: rows.map((r) => ({
          id: r.id,
          number: r.number,
          status: r.status,
          orderDate: r.order_date,
          expectedDeliveryDate: r.expected_delivery_date,
          currency: r.currency,
          vendor: { id: r.vendor_id, name: r.vendor_name },
          qtyOrdered: qty(r.qty_ordered),
          qtyReceived: qty(r.qty_received),
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/purchase-orders/:id',
    auth: 'user',
    permission: 'orders.view',
    params: idParams,
    idOf: 'purchase_order',
    async handler({ trx, tenant, params }) {
      const o = await getPurchaseOrder(trx, tenant.id, params.id);
      if (!o) throw notFound();
      return { order: o };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchase-orders',
    auth: 'user',
    permission: 'orders.manage',
    body: createPurchaseOrderBody,
    async handler(ctx) {
      const { trx, tenant, body, user } = ctx;
      await assertRefs(trx, tenant.id, 'vendor', [body.vendorId], { activeOnly: true });
      await assertRefs(trx, tenant.id, 'store', [body.deliverToStoreId], { activeOnly: true });
      await assertRefs(
        trx,
        tenant.id,
        'item',
        body.lines.map((l) => l.itemId),
        { activeOnly: true },
      );
      const o = await trx
        .insertInto('purchase_order')
        .values({
          tenant_id: tenant.id,
          number: await nextDocNumber(trx, 'PO'),
          vendor_id: body.vendorId,
          order_date: body.orderDate,
          expected_delivery_date: body.expectedDeliveryDate ?? null,
          deliver_to_store_id: body.deliverToStoreId ?? null,
          currency: body.currency ?? 'ETB',
          exchange_rate: body.exchangeRate ?? '1',
          note: body.note ?? null,
          created_by: user!.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeLines(trx, tenant.id, o.id, body.lines);
      const order = (await getPurchaseOrder(trx, tenant.id, o.id))!;
      await ctx.audit({
        action: 'purchase_order.create',
        entityType: 'purchase_order',
        entityId: o.id,
        after: order,
      });
      ctx.reply.code(201);
      return { order };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/purchase-orders/:id',
    auth: 'user',
    permission: 'orders.manage',
    params: idParams,
    body: updatePurchaseOrderBody,
    idOf: 'purchase_order',
    async handler(ctx) {
      const { trx, tenant, body, params } = ctx;
      await lockDraft(trx, 'purchase_order', tenant.id, params.id, EDITABLE);
      const before = (await getPurchaseOrder(trx, tenant.id, params.id))!;
      await assertRefs(trx, tenant.id, 'vendor', [body.vendorId], { activeOnly: true });
      await assertRefs(trx, tenant.id, 'store', [body.deliverToStoreId], { activeOnly: true });
      await assertRefs(
        trx,
        tenant.id,
        'item',
        (body.lines ?? []).map((l) => l.itemId),
        { activeOnly: true },
      );
      const set = {
        vendor_id: body.vendorId,
        order_date: body.orderDate,
        expected_delivery_date: body.expectedDeliveryDate,
        deliver_to_store_id: body.deliverToStoreId,
        currency: body.currency,
        exchange_rate: body.exchangeRate,
        note: body.note,
      };
      const values = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
      if (Object.keys(values).length > 0)
        await trx
          .updateTable('purchase_order')
          .set(values)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      if (body.lines) await writeLines(trx, tenant.id, params.id, body.lines);
      const order = (await getPurchaseOrder(trx, tenant.id, params.id))!;
      await ctx.audit({
        action: 'purchase_order.update',
        entityType: 'purchase_order',
        entityId: params.id,
        before,
        after: order,
      });
      return { order };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchase-orders/:id/send',
    auth: 'user',
    permission: 'orders.manage',
    params: idParams,
    idOf: 'purchase_order',
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      await lockDraft(trx, 'purchase_order', tenant.id, params.id, ['draft']);
      await trx
        .updateTable('purchase_order')
        .set({ status: 'sent' })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      const order = (await getPurchaseOrder(trx, tenant.id, params.id))!;
      await ctx.audit({
        action: 'purchase_order.send',
        entityType: 'purchase_order',
        entityId: params.id,
        after: { status: 'sent' },
      });
      return { order };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchase-orders/:id/cancel',
    auth: 'user',
    permission: 'orders.manage',
    params: idParams,
    idOf: 'purchase_order',
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      // draft/sent means nothing was received yet; after a receipt, "close short" is the way out.
      const { status } = await lockDraft(trx, 'purchase_order', tenant.id, params.id, EDITABLE);
      const used = await trx
        .selectFrom('purchase')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('order_id', '=', params.id)
        .where('status', '=', 'draft')
        .executeTakeFirst();
      if (used) throw conflict('A draft purchase uses this order. Discard it first.');
      await trx
        .updateTable('purchase_order')
        .set({ status: 'cancelled' })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      await ctx.audit({
        action: 'purchase_order.cancel',
        entityType: 'purchase_order',
        entityId: params.id,
        before: { status },
        after: { status: 'cancelled' },
      });
      return { order: (await getPurchaseOrder(trx, tenant.id, params.id))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchase-orders/:id/close',
    auth: 'user',
    permission: 'orders.manage',
    params: idParams,
    idOf: 'purchase_order',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      if (!(await getPurchaseOrder(trx, tenant.id, params.id))) throw notFound();
      await closePurchaseOrder(engineCtx(ctx), params.id); // audits itself
      return { order: (await getPurchaseOrder(trx, tenant.id, params.id))! };
    },
  }),
];
