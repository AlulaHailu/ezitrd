// Stock adjustments (Phase 3): count corrections, damage, loss, expiry, other, and OPENING stock.
// Increases need a unit cost and create a new batch; decreases take stock oldest first (or from a chosen
// batch). Posting (packages/stock-engine postAdjustment) gives the gapless number ADJ-0001.
import { sql, type TenantTx } from '@ezitrd/db';
import { cancelAdjustment, postAdjustment } from '@ezitrd/stock-engine';
import {
  cancelPostedBody,
  createAdjustmentBody,
  docListQuery,
  updateAdjustmentBody,
  uuid,
  type CreateAdjustmentBody,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { assertRefs, cancellationOf, engineCtx, itemsOf, lockDraft, namesOf } from '../services/documents';
import { likePattern } from '../services/list';

const idParams = z.object({ id: uuid });

export async function getAdjustment(trx: TenantTx, tenantId: string, id: string) {
  const a = await trx
    .selectFrom('stock_adjustment')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!a) return null;
  const lines = await trx
    .selectFrom('adjustment_line as l')
    .leftJoin('batch as b', (j) =>
      j.onRef('b.tenant_id', '=', 'l.tenant_id').onRef('b.id', '=', 'l.batch_id'),
    )
    .selectAll('l')
    .select('b.batch_no')
    .where('l.tenant_id', '=', tenantId)
    .where('l.adjustment_id', '=', id)
    .orderBy('l.line_no')
    .orderBy('l.id')
    .execute();
  const stores = await namesOf(trx, tenantId, 'store', [a.store_id]);
  const items = await itemsOf(
    trx,
    tenantId,
    lines.map((l) => l.item_id),
  );
  return {
    id: a.id,
    number: a.number,
    status: a.status,
    store: { id: a.store_id, name: stores.get(a.store_id) ?? '' },
    adjustmentDate: a.adjustment_date,
    reason: a.reason,
    note: a.note,
    createdAt: a.created_at,
    cancellation: await cancellationOf(trx, tenantId, a),
    // D-100: the unit cost shown is the one typed on this document (needed to add stock), not a derived cost.
    lines: lines.map((l) => ({
      id: l.id,
      item: { id: l.item_id, ...(items.get(l.item_id) ?? { sku: '', name: '' }) },
      qtyDelta: l.qty_delta,
      unitCost: l.unit_cost,
      batch: l.batch_id ? { id: l.batch_id, batchNo: l.batch_no } : null,
    })),
  };
}

async function checkContent(
  trx: TenantTx,
  tenantId: string,
  storeId: string,
  reason: string,
  lines: CreateAdjustmentBody['lines'],
) {
  await assertRefs(
    trx,
    tenantId,
    'item',
    lines.map((l) => l.itemId),
  );
  for (const [i, l] of lines.entries()) {
    const adding = !l.qtyDelta.startsWith('-');
    if (adding && !l.unitCost)
      throw badRequest(`Line ${i + 1}: unit cost is required when adding stock`, { line: i + 1 });
    if (adding && l.batchId)
      throw badRequest(`Line ${i + 1}: adding stock creates a new batch; leave the batch empty`, {
        line: i + 1,
      });
    if (!adding && reason === 'opening')
      throw badRequest('Opening stock can only add stock', { line: i + 1 });
  }
  // A chosen batch must be this tenant's, in this store, of this item.
  const chosen = lines.filter((l) => l.batchId);
  if (chosen.length === 0) return;
  const rows = await trx
    .selectFrom('batch')
    .select(['id', 'item_id', 'store_id'])
    .where('tenant_id', '=', tenantId)
    .where(
      'id',
      'in',
      chosen.map((l) => l.batchId!),
    )
    .execute();
  for (const l of chosen) {
    const b = rows.find((r) => r.id === l.batchId);
    if (!b || b.item_id !== l.itemId || b.store_id !== storeId)
      throw badRequest('Unknown batch for this item and store', { field: 'batchId' });
  }
}

async function writeLines(
  trx: TenantTx,
  tenantId: string,
  adjustmentId: string,
  lines: CreateAdjustmentBody['lines'],
) {
  await trx
    .deleteFrom('adjustment_line')
    .where('tenant_id', '=', tenantId)
    .where('adjustment_id', '=', adjustmentId)
    .execute();
  for (const [i, l] of lines.entries()) {
    await trx
      .insertInto('adjustment_line')
      .values({
        tenant_id: tenantId,
        adjustment_id: adjustmentId,
        item_id: l.itemId,
        qty_delta: l.qtyDelta,
        unit_cost: l.qtyDelta.startsWith('-') ? null : (l.unitCost ?? null),
        batch_id: l.batchId ?? null,
        line_no: i + 1,
      })
      .execute();
  }
}

export const adjustmentRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/adjustments',
    auth: 'user',
    permission: 'stock.view',
    query: docListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('stock_adjustment as a')
        .innerJoin('store as s', (j) =>
          j.onRef('s.tenant_id', '=', 'a.tenant_id').onRef('s.id', '=', 'a.store_id'),
        )
        .where('a.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('a.status', '=', query.status);
      if (query.q) {
        const p = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([eb(sql`lower(coalesce(a.number, ''))`, 'like', p), eb(sql`lower(s.name)`, 'like', p)]),
        );
      }
      const rows = await q
        .select([
          'a.id',
          'a.number',
          'a.status',
          'a.adjustment_date',
          'a.reason',
          's.id as store_id',
          's.name as store_name',
        ])
        .select(
          sql<number>`(SELECT count(*)::int FROM adjustment_line l WHERE l.tenant_id = a.tenant_id AND l.adjustment_id = a.id)`.as(
            'line_count',
          ),
        )
        .orderBy('a.adjustment_date', 'desc')
        .orderBy('a.created_at', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        adjustments: rows.map((r) => ({
          id: r.id,
          number: r.number,
          status: r.status,
          adjustmentDate: r.adjustment_date,
          reason: r.reason,
          store: { id: r.store_id, name: r.store_name },
          lineCount: r.line_count,
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/adjustments/:id',
    auth: 'user',
    permission: 'stock.view',
    params: idParams,
    idOf: 'stock_adjustment',
    async handler({ trx, tenant, params }) {
      const a = await getAdjustment(trx, tenant.id, params.id);
      if (!a) throw notFound();
      return { adjustment: a };
    },
  }),

  route({
    method: 'POST',
    url: '/api/adjustments',
    auth: 'user',
    permission: 'stock.adjust',
    body: createAdjustmentBody,
    async handler(ctx) {
      const { trx, tenant, body, user } = ctx;
      await assertRefs(trx, tenant.id, 'store', [body.storeId], { activeOnly: true });
      await checkContent(trx, tenant.id, body.storeId, body.reason, body.lines);
      const a = await trx
        .insertInto('stock_adjustment')
        .values({
          tenant_id: tenant.id,
          store_id: body.storeId,
          adjustment_date: body.adjustmentDate,
          reason: body.reason,
          note: body.note ?? null,
          created_by: user!.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeLines(trx, tenant.id, a.id, body.lines);
      const adjustment = (await getAdjustment(trx, tenant.id, a.id))!;
      await ctx.audit({
        action: 'stock_adjustment.create',
        entityType: 'stock_adjustment',
        entityId: a.id,
        after: adjustment,
      });
      ctx.reply.code(201);
      return { adjustment };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/adjustments/:id',
    auth: 'user',
    permission: 'stock.adjust',
    params: idParams,
    body: updateAdjustmentBody,
    idOf: 'stock_adjustment',
    async handler(ctx) {
      const { trx, tenant, body, params } = ctx;
      await lockDraft(trx, 'stock_adjustment', tenant.id, params.id);
      const before = (await getAdjustment(trx, tenant.id, params.id))!;
      const storeId = body.storeId ?? before.store.id;
      const reason = body.reason ?? before.reason;
      const lines =
        body.lines ??
        before.lines.map((l) => ({
          itemId: l.item.id,
          qtyDelta: l.qtyDelta,
          unitCost: l.unitCost,
          batchId: l.batch?.id ?? null,
        }));
      await assertRefs(trx, tenant.id, 'store', [body.storeId], { activeOnly: true });
      await checkContent(trx, tenant.id, storeId, reason, lines);
      const set = {
        store_id: body.storeId,
        adjustment_date: body.adjustmentDate,
        reason: body.reason,
        note: body.note,
      };
      const values = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
      if (Object.keys(values).length > 0)
        await trx
          .updateTable('stock_adjustment')
          .set(values)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      if (body.lines) await writeLines(trx, tenant.id, params.id, body.lines);
      const adjustment = (await getAdjustment(trx, tenant.id, params.id))!;
      await ctx.audit({
        action: 'stock_adjustment.update',
        entityType: 'stock_adjustment',
        entityId: params.id,
        before,
        after: adjustment,
      });
      return { adjustment };
    },
  }),

  route({
    method: 'POST',
    url: '/api/adjustments/:id/post',
    auth: 'user',
    permission: 'stock.adjust',
    params: idParams,
    idOf: 'stock_adjustment',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      if (!(await getAdjustment(trx, tenant.id, params.id))) throw notFound();
      await postAdjustment(engineCtx(ctx), params.id);
      return { adjustment: (await getAdjustment(trx, tenant.id, params.id))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/adjustments/:id/discard',
    auth: 'user',
    permission: 'stock.adjust',
    params: idParams,
    idOf: 'stock_adjustment',
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      await lockDraft(trx, 'stock_adjustment', tenant.id, params.id);
      await trx
        .updateTable('stock_adjustment')
        .set({ status: 'cancelled' })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      await ctx.audit({
        action: 'stock_adjustment.discard',
        entityType: 'stock_adjustment',
        entityId: params.id,
        before: { status: 'draft' },
        after: { status: 'cancelled' },
      });
      return { adjustment: (await getAdjustment(trx, tenant.id, params.id))! };
    },
  }),
  // Cancel a POSTED document: reversing movements dated today, reason required, number kept (D-106).
  route({
    method: 'POST',
    url: '/api/adjustments/:id/cancel',
    auth: 'user',
    permission: 'stock.adjust',
    params: idParams,
    body: cancelPostedBody,
    idOf: 'stock_adjustment',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      if (!(await getAdjustment(trx, tenant.id, params.id))) throw notFound();
      await cancelAdjustment(engineCtx(ctx), params.id, body.reason);
      return { adjustment: (await getAdjustment(trx, tenant.id, params.id))! };
    },
  }),
];
