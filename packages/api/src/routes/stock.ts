// Stock views (Phase 3, read only) and Settings -> Stock (D-92).
// Quantities come from stock_balance (kept by packages/stock-engine); values from batch.unit_cost (landed cost).
// D-100: values and costs are only returned to users with reports.cost_margin.
import { sql } from '@ezitrd/db';
import { inTransitValue } from '@ezitrd/stock-engine';
import {
  D,
  dec,
  money,
  movementQuery,
  qty,
  stockQuery,
  updateStockSettingsBody,
  uuid,
  type Dec,
} from '@ezitrd/shared';
import { z } from 'zod';
import { route, type RouteDef } from '../http/route';
import { canSeeCost, engineCtx } from '../services/documents';
import { likePattern } from '../services/list';

const DOC_TABLE = {
  purchase: 'purchase',
  sale: 'sale',
  transfer: 'transfer',
  adjustment: 'stock_adjustment',
  purchase_return: 'purchase_return',
  sales_return: 'sales_return',
} as const;

const batchQuery = z.object({ itemId: uuid, storeId: uuid.optional() });

export const stockRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/stock/on-hand',
    auth: 'user',
    permission: 'stock.view',
    query: stockQuery,
    async handler({ trx, tenant, query, user }) {
      const cost = canSeeCost(user);
      // Every active item x active store pair that has stock (or a reorder level, or all with includeZero).
      let q = trx
        .selectFrom('item as i')
        .innerJoin('store as s', (j) => j.onRef('s.tenant_id', '=', 'i.tenant_id'))
        .leftJoin('item_store_reorder as r', (j) =>
          j
            .onRef('r.tenant_id', '=', 'i.tenant_id')
            .onRef('r.item_id', '=', 'i.id')
            .onRef('r.store_id', '=', 's.id'),
        )
        .where('i.tenant_id', '=', tenant.id)
        .where('i.is_active', '=', true)
        .where('s.is_active', '=', true);
      if (query.storeId) q = q.where('s.id', '=', query.storeId);
      if (query.itemIds) q = q.where('i.id', 'in', query.itemIds);
      if (query.q) {
        const p = likePattern(query.q);
        q = q.where((eb) => eb.or([eb(sql`lower(i.name)`, 'like', p), eb(sql`lower(i.sku)`, 'like', p)]));
      }
      const onHand = sql<string>`coalesce((SELECT sum(sb.qty_on_hand) FROM stock_balance sb
          WHERE sb.tenant_id = i.tenant_id AND sb.item_id = i.id AND sb.store_id = s.id), 0)`;
      const value = sql<string>`coalesce((SELECT sum(sb.qty_on_hand * b.unit_cost) FROM stock_balance sb
          JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
          WHERE sb.tenant_id = i.tenant_id AND sb.item_id = i.id AND sb.store_id = s.id), 0)`;
      if (query.includeZero !== 'true')
        q = q.where((eb) => eb.or([eb(onHand, '>', sql<string>`0`), eb('r.min_qty', '>', '0')]));
      const rows = await q
        .select([
          'i.id as item_id',
          'i.sku',
          'i.name as item_name',
          's.id as store_id',
          's.name as store_name',
          'r.min_qty',
        ])
        .select(onHand.as('qty'))
        .select(value.as('value'))
        .orderBy('i.name')
        .orderBy('s.name')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        rows: rows.map((r) => ({
          item: { id: r.item_id, sku: r.sku, name: r.item_name },
          store: { id: r.store_id, name: r.store_name },
          qty: qty(r.qty),
          minQty: r.min_qty,
          belowMin: r.min_qty !== null && dec(qty(r.qty)).lt(r.min_qty),
          ...(cost ? { value: money(r.value) } : {}),
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/stock/batches',
    auth: 'user',
    permission: 'stock.view',
    query: batchQuery,
    async handler({ trx, tenant, query, user }) {
      const cost = canSeeCost(user);
      let q = trx
        .selectFrom('stock_balance as sb')
        .innerJoin('batch as b', (j) =>
          j.onRef('b.tenant_id', '=', 'sb.tenant_id').onRef('b.id', '=', 'sb.batch_id'),
        )
        .innerJoin('store as s', (j) =>
          j.onRef('s.tenant_id', '=', 'sb.tenant_id').onRef('s.id', '=', 'sb.store_id'),
        )
        .where('sb.tenant_id', '=', tenant.id)
        .where('sb.item_id', '=', query.itemId)
        .where('sb.qty_on_hand', '>', '0');
      if (query.storeId) q = q.where('sb.store_id', '=', query.storeId);
      const rows = await q
        .select(['b.id', 'b.batch_no', 'b.received_date', 'b.unit_cost', 'b.qty_received', 'b.source_type'])
        .select(['sb.qty_on_hand', 's.id as store_id', 's.name as store_name'])
        .orderBy('b.received_date')
        .orderBy('b.created_at')
        .orderBy('b.id')
        .execute();
      return {
        batches: rows.map((r) => ({
          id: r.id,
          batchNo: r.batch_no,
          receivedDate: r.received_date,
          sourceType: r.source_type,
          store: { id: r.store_id, name: r.store_name },
          qtyReceived: r.qty_received,
          qtyOnHand: r.qty_on_hand,
          ...(cost ? { unitCost: r.unit_cost } : {}),
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/stock/movements',
    auth: 'user',
    permission: 'stock.view',
    query: movementQuery,
    async handler({ trx, tenant, query, user }) {
      const cost = canSeeCost(user);
      let q = trx
        .selectFrom('stock_movement as m')
        .innerJoin('batch as b', (j) =>
          j.onRef('b.tenant_id', '=', 'm.tenant_id').onRef('b.id', '=', 'm.batch_id'),
        )
        .innerJoin('store as s', (j) =>
          j.onRef('s.tenant_id', '=', 'm.tenant_id').onRef('s.id', '=', 'm.store_id'),
        )
        .innerJoin('item as i', (j) =>
          j.onRef('i.tenant_id', '=', 'm.tenant_id').onRef('i.id', '=', 'm.item_id'),
        )
        .where('m.tenant_id', '=', tenant.id);
      if (query.itemId) q = q.where('m.item_id', '=', query.itemId);
      if (query.storeId) q = q.where('m.store_id', '=', query.storeId);
      if (query.batchId) q = q.where('m.batch_id', '=', query.batchId);
      const rows = await q
        .select([
          'm.id',
          'm.movement_date',
          'm.movement_type',
          'm.qty_delta',
          'm.unit_cost',
          'm.doc_type',
          'm.doc_id',
          'm.recorded_at',
          'b.id as batch_id',
          'b.batch_no',
          's.id as store_id',
          's.name as store_name',
          'i.id as item_id',
          'i.sku',
          'i.name as item_name',
        ])
        .orderBy('m.movement_date', 'desc')
        .orderBy('m.recorded_at', 'desc')
        .orderBy('m.id', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      // Document numbers, one query per document type that appears.
      const numbers = new Map<string, string | null>();
      for (const [docType, table] of Object.entries(DOC_TABLE)) {
        const ids = [...new Set(rows.filter((r) => r.doc_type === docType).map((r) => r.doc_id))];
        if (ids.length === 0) continue;
        const docs = await trx
          .selectFrom(table)
          .select(['id', 'number'])
          .where('tenant_id', '=', tenant.id)
          .where('id', 'in', ids)
          .execute();
        for (const d of docs) numbers.set(d.id, d.number);
      }
      return {
        movements: rows.map((r) => ({
          id: r.id,
          date: r.movement_date,
          type: r.movement_type,
          qtyDelta: r.qty_delta,
          ...(cost ? { unitCost: r.unit_cost } : {}),
          doc: { type: r.doc_type, id: r.doc_id, number: numbers.get(r.doc_id) ?? null },
          batch: { id: r.batch_id, batchNo: r.batch_no },
          store: { id: r.store_id, name: r.store_name },
          item: { id: r.item_id, sku: r.sku, name: r.item_name },
          recordedAt: r.recorded_at,
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/stock/valuation',
    auth: 'user',
    permission: 'reports.cost_margin',
    async handler(ctx) {
      const { trx, tenant } = ctx;
      const rows = await trx
        .selectFrom('store as s')
        .where('s.tenant_id', '=', tenant.id)
        .select(['s.id', 's.name', 's.is_active'])
        .select(
          sql<string>`coalesce((SELECT sum(sb.qty_on_hand * b.unit_cost) FROM stock_balance sb
              JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
              WHERE sb.tenant_id = s.tenant_id AND sb.store_id = s.id), 0)`.as('value'),
        )
        .orderBy('s.name')
        .execute();
      // Inactive stores are listed only while they still hold stock.
      const stores = rows
        .filter((r) => r.is_active || !dec(money(r.value)).isZero())
        .map((r) => ({ store: { id: r.id, name: r.name }, value: money(r.value) }));
      const onHand = rows.reduce((s: Dec, r) => s.plus(money(r.value)), new D(0));
      const inTransit = await inTransitValue(engineCtx(ctx));
      return {
        stores,
        onHand: money(onHand),
        inTransit: money(inTransit),
        total: money(onHand.plus(inTransit)),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/settings/stock',
    auth: 'user',
    permission: 'settings.manage',
    async handler({ trx, tenant }) {
      const t = await trx
        .selectFrom('tenant')
        .select(['backdate_window_days', 'period_locked_until'])
        .where('id', '=', tenant.id)
        .executeTakeFirstOrThrow();
      return { backdateWindowDays: t.backdate_window_days, periodLockedUntil: t.period_locked_until };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/settings/stock',
    auth: 'user',
    permission: 'settings.manage',
    body: updateStockSettingsBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const before = await trx
        .selectFrom('tenant')
        .select(['backdate_window_days', 'period_locked_until'])
        .where('id', '=', tenant.id)
        .executeTakeFirstOrThrow();
      const set = {
        backdate_window_days: body.backdateWindowDays,
        period_locked_until: body.periodLockedUntil,
      };
      const values = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
      if (Object.keys(values).length > 0)
        await trx.updateTable('tenant').set(values).where('id', '=', tenant.id).execute();
      const after = await trx
        .selectFrom('tenant')
        .select(['backdate_window_days', 'period_locked_until'])
        .where('id', '=', tenant.id)
        .executeTakeFirstOrThrow();
      await ctx.audit({
        action: 'settings.stock_update',
        entityType: 'tenant',
        entityId: tenant.id,
        before,
        after,
      });
      return { backdateWindowDays: after.backdate_window_days, periodLockedUntil: after.period_locked_until };
    },
  }),
];
