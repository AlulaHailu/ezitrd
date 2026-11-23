// Transfers between stores (Phase 3). draft -> dispatch (stock leaves the source store, FIFO) -> in_transit
// -> receive (child batches in the destination store, same age, cost + extra cost by quantity, D-97).
// A draft or in-transit transfer can be cancelled (in transit: the stock goes back, dated today).
import { sql, type TenantTx } from '@ezitrd/db';
import { cancelTransfer, dispatchTransfer, receiveTransfer } from '@ezitrd/stock-engine';
import {
  createTransferBody,
  docListQuery,
  receiveTransferBody,
  updateTransferBody,
  uuid,
  type CreateTransferBody,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../http/errors';
import { route, type CurrentUser, type RouteDef } from '../http/route';
import {
  assertRefs,
  canSeeCost,
  engineCtx,
  itemsOf,
  lockDraft,
  namesOf,
  nextDocNumber,
} from '../services/documents';
import { likePattern } from '../services/list';

const idParams = z.object({ id: uuid });

export async function getTransfer(trx: TenantTx, tenantId: string, id: string, user: CurrentUser | null) {
  const t = await trx
    .selectFrom('transfer')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!t) return null;
  const lines = await trx
    .selectFrom('transfer_line')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('transfer_id', '=', id)
    .orderBy('line_no')
    .orderBy('id')
    .execute();
  // Which batches each line took (written by the engine at dispatch).
  const slices = lines.length
    ? await trx
        .selectFrom('transfer_line_batch as tb')
        .innerJoin('batch as b', (j) =>
          j.onRef('b.tenant_id', '=', 'tb.tenant_id').onRef('b.id', '=', 'tb.source_batch_id'),
        )
        .selectAll('tb')
        .select('b.batch_no')
        .where('tb.tenant_id', '=', tenantId)
        .where(
          'tb.transfer_line_id',
          'in',
          lines.map((l) => l.id),
        )
        .orderBy('b.received_date')
        .orderBy('b.created_at')
        .orderBy('b.id')
        .execute()
    : [];
  const stores = await namesOf(trx, tenantId, 'store', [t.from_store_id, t.to_store_id]);
  const items = await itemsOf(
    trx,
    tenantId,
    lines.map((l) => l.item_id),
  );
  const cost = canSeeCost(user);
  return {
    id: t.id,
    number: t.number,
    status: t.status,
    fromStore: { id: t.from_store_id, name: stores.get(t.from_store_id) ?? '' },
    toStore: { id: t.to_store_id, name: stores.get(t.to_store_id) ?? '' },
    transferDate: t.transfer_date,
    receivedDate: t.received_date,
    ...(cost ? { extraCost: t.extra_cost } : {}),
    extraCostNote: t.extra_cost_note,
    note: t.note,
    createdAt: t.created_at,
    lines: lines.map((l) => ({
      id: l.id,
      item: { id: l.item_id, ...(items.get(l.item_id) ?? { sku: '', name: '' }) },
      qty: l.qty,
      batches: slices
        .filter((s) => s.transfer_line_id === l.id)
        .map((s) => ({
          batchId: s.source_batch_id,
          batchNo: s.batch_no,
          qty: s.qty,
          ...(cost ? { sourceUnitCost: s.source_unit_cost, transferUnitCost: s.transfer_unit_cost } : {}),
        })),
    })),
  };
}

async function writeLines(
  trx: TenantTx,
  tenantId: string,
  transferId: string,
  lines: CreateTransferBody['lines'],
) {
  await trx
    .deleteFrom('transfer_line')
    .where('tenant_id', '=', tenantId)
    .where('transfer_id', '=', transferId)
    .execute();
  for (const [i, l] of lines.entries()) {
    await trx
      .insertInto('transfer_line')
      .values({ tenant_id: tenantId, transfer_id: transferId, item_id: l.itemId, qty: l.qty, line_no: i + 1 })
      .execute();
  }
}

async function checkRefs(
  trx: TenantTx,
  tenantId: string,
  b: { fromStoreId?: string; toStoreId?: string; lines?: CreateTransferBody['lines'] },
) {
  await assertRefs(trx, tenantId, 'store', [b.fromStoreId, b.toStoreId], { activeOnly: true });
  await assertRefs(
    trx,
    tenantId,
    'item',
    (b.lines ?? []).map((l) => l.itemId),
  );
}

export const transferRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/transfers',
    auth: 'user',
    permission: 'transfers.view',
    query: docListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('transfer as t')
        .innerJoin('store as f', (j) =>
          j.onRef('f.tenant_id', '=', 't.tenant_id').onRef('f.id', '=', 't.from_store_id'),
        )
        .innerJoin('store as d', (j) =>
          j.onRef('d.tenant_id', '=', 't.tenant_id').onRef('d.id', '=', 't.to_store_id'),
        )
        .where('t.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('t.status', '=', query.status);
      if (query.q) {
        const p = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([
            eb(sql`lower(t.number)`, 'like', p),
            eb(sql`lower(f.name)`, 'like', p),
            eb(sql`lower(d.name)`, 'like', p),
          ]),
        );
      }
      const rows = await q
        .select(['t.id', 't.number', 't.status', 't.transfer_date', 't.received_date'])
        .select(['f.id as from_id', 'f.name as from_name', 'd.id as to_id', 'd.name as to_name'])
        .select(
          sql<number>`(SELECT count(*)::int FROM transfer_line l WHERE l.tenant_id = t.tenant_id AND l.transfer_id = t.id)`.as(
            'line_count',
          ),
        )
        .orderBy('t.transfer_date', 'desc')
        .orderBy('t.number', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        transfers: rows.map((r) => ({
          id: r.id,
          number: r.number,
          status: r.status,
          transferDate: r.transfer_date,
          receivedDate: r.received_date,
          fromStore: { id: r.from_id, name: r.from_name },
          toStore: { id: r.to_id, name: r.to_name },
          lineCount: r.line_count,
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/transfers/:id',
    auth: 'user',
    permission: 'transfers.view',
    params: idParams,
    idOf: 'transfer',
    async handler({ trx, tenant, params, user }) {
      const t = await getTransfer(trx, tenant.id, params.id, user);
      if (!t) throw notFound();
      return { transfer: t };
    },
  }),

  route({
    method: 'POST',
    url: '/api/transfers',
    auth: 'user',
    permission: 'transfers.create',
    body: createTransferBody,
    async handler(ctx) {
      const { trx, tenant, body, user } = ctx;
      if (body.fromStoreId === body.toStoreId)
        throw badRequest('Choose two different stores', { field: 'toStoreId' });
      await checkRefs(trx, tenant.id, body);
      const t = await trx
        .insertInto('transfer')
        .values({
          tenant_id: tenant.id,
          number: await nextDocNumber(trx, 'TRF'),
          from_store_id: body.fromStoreId,
          to_store_id: body.toStoreId,
          transfer_date: body.transferDate,
          extra_cost: body.extraCost ?? '0',
          extra_cost_note: body.extraCostNote ?? null,
          note: body.note ?? null,
          created_by: user!.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeLines(trx, tenant.id, t.id, body.lines);
      const transfer = (await getTransfer(trx, tenant.id, t.id, user))!;
      await ctx.audit({ action: 'transfer.create', entityType: 'transfer', entityId: t.id, after: transfer });
      ctx.reply.code(201);
      return { transfer };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/transfers/:id',
    auth: 'user',
    permission: 'transfers.create',
    params: idParams,
    body: updateTransferBody,
    idOf: 'transfer',
    async handler(ctx) {
      const { trx, tenant, body, params, user } = ctx;
      await lockDraft(trx, 'transfer', tenant.id, params.id);
      const before = (await getTransfer(trx, tenant.id, params.id, user))!;
      const from = body.fromStoreId ?? before.fromStore.id;
      const to = body.toStoreId ?? before.toStore.id;
      if (from === to) throw badRequest('Choose two different stores', { field: 'toStoreId' });
      await checkRefs(trx, tenant.id, body);
      const set = {
        from_store_id: body.fromStoreId,
        to_store_id: body.toStoreId,
        transfer_date: body.transferDate,
        extra_cost: body.extraCost,
        extra_cost_note: body.extraCostNote,
        note: body.note,
      };
      const values = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
      if (Object.keys(values).length > 0)
        await trx
          .updateTable('transfer')
          .set(values)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      if (body.lines) await writeLines(trx, tenant.id, params.id, body.lines);
      const transfer = (await getTransfer(trx, tenant.id, params.id, user))!;
      await ctx.audit({
        action: 'transfer.update',
        entityType: 'transfer',
        entityId: params.id,
        before,
        after: transfer,
      });
      return { transfer };
    },
  }),

  route({
    method: 'POST',
    url: '/api/transfers/:id/dispatch',
    auth: 'user',
    permission: 'transfers.create',
    params: idParams,
    idOf: 'transfer',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, user } = ctx;
      if (!(await getTransfer(trx, tenant.id, params.id, user))) throw notFound();
      await dispatchTransfer(engineCtx(ctx), params.id);
      return { transfer: (await getTransfer(trx, tenant.id, params.id, user))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/transfers/:id/receive',
    auth: 'user',
    permission: 'transfers.receive',
    params: idParams,
    body: receiveTransferBody,
    idOf: 'transfer',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body, user } = ctx;
      if (!(await getTransfer(trx, tenant.id, params.id, user))) throw notFound();
      await receiveTransfer(engineCtx(ctx), params.id, body.receivedDate);
      return { transfer: (await getTransfer(trx, tenant.id, params.id, user))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/transfers/:id/cancel',
    auth: 'user',
    permission: 'transfers.create',
    params: idParams,
    idOf: 'transfer',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, user } = ctx;
      if (!(await getTransfer(trx, tenant.id, params.id, user))) throw notFound();
      await cancelTransfer(engineCtx(ctx), params.id);
      return { transfer: (await getTransfer(trx, tenant.id, params.id, user))! };
    },
  }),
];
