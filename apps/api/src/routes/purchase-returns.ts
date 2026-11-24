// Purchase returns (Phase 3): goods sent back to a vendor, out of a specific batch at that batch's cost.
// A line can name the purchase line instead of the batch: the batch then defaults to the one that line created.
// Credit per line: empty = default (D-94: qty x purchase price in ETB), or a typed amount.
import { sql, type TenantTx } from '@ezitrd/db';
import { cancelPurchaseReturn, postPurchaseReturn } from '@ezitrd/stock-engine';
import {
  cancelPostedBody,
  createPurchaseReturnBody,
  docListQuery,
  updatePurchaseReturnBody,
  uuid,
  type CreatePurchaseReturnBody,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../http/errors';
import { route, type CurrentUser, type RouteDef } from '../http/route';
import {
  assertRefs,
  canSeeCost,
  cancellationOf,
  engineCtx,
  itemsOf,
  lockDraft,
  namesOf,
} from '../services/documents';
import { likePattern } from '../services/list';

const idParams = z.object({ id: uuid });

export async function getPurchaseReturn(
  trx: TenantTx,
  tenantId: string,
  id: string,
  user: CurrentUser | null,
) {
  const r = await trx
    .selectFrom('purchase_return')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!r) return null;
  const lines = await trx
    .selectFrom('purchase_return_line as l')
    .innerJoin('batch as b', (j) =>
      j.onRef('b.tenant_id', '=', 'l.tenant_id').onRef('b.id', '=', 'l.batch_id'),
    )
    .selectAll('l')
    .select('b.batch_no')
    .where('l.tenant_id', '=', tenantId)
    .where('l.return_id', '=', id)
    .orderBy('l.line_no')
    .orderBy('l.id')
    .execute();
  const purchase = r.purchase_id
    ? await trx
        .selectFrom('purchase')
        .select(['id', 'number'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', r.purchase_id)
        .executeTakeFirst()
    : undefined;
  const vendors = await namesOf(trx, tenantId, 'vendor', [r.vendor_id]);
  const stores = await namesOf(trx, tenantId, 'store', [r.store_id]);
  const items = await itemsOf(
    trx,
    tenantId,
    lines.map((l) => l.item_id),
  );
  // D-125: VAT copied from the purchase(s), written at posting. Empty on a draft and when nothing was taxed.
  const taxLines = await trx
    .selectFrom('document_tax_line')
    .select(['kind', 'rate_pct', 'base_amount', 'tax_amount'])
    .where('tenant_id', '=', tenantId)
    .where('doc_type', '=', 'purchase_return')
    .where('doc_id', '=', id)
    .orderBy('rate_pct')
    .execute();
  const cost = canSeeCost(user);
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    vendor: { id: r.vendor_id, name: vendors.get(r.vendor_id) ?? '' },
    store: { id: r.store_id, name: stores.get(r.store_id) ?? '' },
    purchase: purchase ? { id: purchase.id, number: purchase.number } : null,
    returnDate: r.return_date,
    note: r.note,
    subtotal: r.subtotal,
    taxTotal: r.tax_total,
    creditTotal: r.credit_total,
    taxLines: taxLines.map((t) => ({
      kind: t.kind,
      ratePct: t.rate_pct,
      base: t.base_amount,
      tax: t.tax_amount,
    })),
    createdAt: r.created_at,
    cancellation: await cancellationOf(trx, tenantId, r),
    lines: lines.map((l) => ({
      id: l.id,
      item: { id: l.item_id, ...(items.get(l.item_id) ?? { sku: '', name: '' }) },
      batch: { id: l.batch_id, batchNo: l.batch_no },
      purchaseLineId: l.purchase_line_id,
      qty: l.qty,
      creditAmount: l.credit_amount, // null on a draft = default credit
      taxAmount: l.tax_amount,
      ...(cost && r.status !== 'draft' ? { unitCost: l.unit_cost } : {}),
    })),
  };
}

type Line = CreatePurchaseReturnBody['lines'][number];

/** Fill in the batch from the purchase line where it was left out, and check every reference. */
async function resolveLines(
  trx: TenantTx,
  tenantId: string,
  storeId: string,
  purchaseId: string | null,
  lines: Line[],
): Promise<(Line & { batchId: string })[]> {
  await assertRefs(
    trx,
    tenantId,
    'item',
    lines.map((l) => l.itemId),
  );
  const plIds = lines.map((l) => l.purchaseLineId).filter((x): x is string => !!x);
  const pls = plIds.length
    ? await trx
        .selectFrom('purchase_line')
        .select(['id', 'purchase_id', 'item_id', 'batch_id'])
        .where('tenant_id', '=', tenantId)
        .where('id', 'in', plIds)
        .execute()
    : [];
  const out: (Line & { batchId: string })[] = [];
  for (const [i, l] of lines.entries()) {
    let batchId = l.batchId ?? null;
    if (l.purchaseLineId) {
      const pl = pls.find((p) => p.id === l.purchaseLineId);
      if (!pl || (purchaseId && pl.purchase_id !== purchaseId) || pl.item_id !== l.itemId)
        throw badRequest(`Line ${i + 1}: unknown purchase line for this item`, { line: i + 1 });
      if (!pl.batch_id) throw badRequest(`Line ${i + 1}: that purchase is not posted yet`, { line: i + 1 });
      batchId ??= pl.batch_id;
    }
    if (!batchId) throw badRequest(`Line ${i + 1}: choose the batch to return`, { line: i + 1 });
    out.push({ ...l, batchId });
  }
  const batches = await trx
    .selectFrom('batch')
    .select(['id', 'item_id', 'store_id'])
    .where('tenant_id', '=', tenantId)
    .where(
      'id',
      'in',
      out.map((l) => l.batchId),
    )
    .execute();
  for (const [i, l] of out.entries()) {
    const b = batches.find((x) => x.id === l.batchId);
    if (!b || b.item_id !== l.itemId || b.store_id !== storeId)
      throw badRequest(`Line ${i + 1}: unknown batch for this item and store`, { line: i + 1 });
  }
  return out;
}

async function writeLines(
  trx: TenantTx,
  tenantId: string,
  returnId: string,
  lines: (Line & { batchId: string })[],
) {
  await trx
    .deleteFrom('purchase_return_line')
    .where('tenant_id', '=', tenantId)
    .where('return_id', '=', returnId)
    .execute();
  for (const [i, l] of lines.entries()) {
    await trx
      .insertInto('purchase_return_line')
      .values({
        tenant_id: tenantId,
        return_id: returnId,
        item_id: l.itemId,
        batch_id: l.batchId,
        purchase_line_id: l.purchaseLineId ?? null,
        qty: l.qty,
        unit_cost: '0', // set from the batch at posting
        credit_amount: l.creditAmount ?? null,
        line_no: i + 1,
      })
      .execute();
  }
}

async function checkPurchase(trx: TenantTx, tenantId: string, purchaseId: string | null, vendorId: string) {
  if (!purchaseId) return;
  const p = await trx
    .selectFrom('purchase')
    .select(['vendor_id', 'status'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', purchaseId)
    .executeTakeFirst();
  if (!p) throw badRequest('Unknown purchase', { field: 'purchaseId' });
  if (p.status !== 'posted')
    throw badRequest('Only a posted purchase can be returned', { field: 'purchaseId' });
  if (p.vendor_id !== vendorId)
    throw badRequest('That purchase is from another vendor', { field: 'purchaseId' });
}

export const purchaseReturnRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/purchase-returns',
    auth: 'user',
    permission: 'purchases.view',
    query: docListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('purchase_return as r')
        .innerJoin('vendor as v', (j) =>
          j.onRef('v.tenant_id', '=', 'r.tenant_id').onRef('v.id', '=', 'r.vendor_id'),
        )
        .innerJoin('store as s', (j) =>
          j.onRef('s.tenant_id', '=', 'r.tenant_id').onRef('s.id', '=', 'r.store_id'),
        )
        .where('r.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('r.status', '=', query.status);
      if (query.q) {
        const p = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([eb(sql`lower(coalesce(r.number, ''))`, 'like', p), eb(sql`lower(v.name)`, 'like', p)]),
        );
      }
      const rows = await q
        .select(['r.id', 'r.number', 'r.status', 'r.return_date', 'r.credit_total'])
        .select(['v.id as vendor_id', 'v.name as vendor_name', 's.id as store_id', 's.name as store_name'])
        .orderBy('r.return_date', 'desc')
        .orderBy('r.created_at', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        returns: rows.map((r) => ({
          id: r.id,
          number: r.number,
          status: r.status,
          returnDate: r.return_date,
          creditTotal: r.credit_total,
          vendor: { id: r.vendor_id, name: r.vendor_name },
          store: { id: r.store_id, name: r.store_name },
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/purchase-returns/:id',
    auth: 'user',
    permission: 'purchases.view',
    params: idParams,
    idOf: 'purchase_return',
    async handler({ trx, tenant, params, user }) {
      const r = await getPurchaseReturn(trx, tenant.id, params.id, user);
      if (!r) throw notFound();
      return { purchaseReturn: r };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchase-returns',
    auth: 'user',
    permission: 'returns.create',
    body: createPurchaseReturnBody,
    async handler(ctx) {
      const { trx, tenant, body, user } = ctx;
      await assertRefs(trx, tenant.id, 'vendor', [body.vendorId]);
      await assertRefs(trx, tenant.id, 'store', [body.storeId], { activeOnly: true });
      await checkPurchase(trx, tenant.id, body.purchaseId ?? null, body.vendorId);
      const lines = await resolveLines(trx, tenant.id, body.storeId, body.purchaseId ?? null, body.lines);
      const r = await trx
        .insertInto('purchase_return')
        .values({
          tenant_id: tenant.id,
          vendor_id: body.vendorId,
          store_id: body.storeId,
          return_date: body.returnDate,
          purchase_id: body.purchaseId ?? null,
          note: body.note ?? null,
          created_by: user!.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeLines(trx, tenant.id, r.id, lines);
      const purchaseReturn = (await getPurchaseReturn(trx, tenant.id, r.id, user))!;
      await ctx.audit({
        action: 'purchase_return.create',
        entityType: 'purchase_return',
        entityId: r.id,
        after: purchaseReturn,
      });
      ctx.reply.code(201);
      return { purchaseReturn };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/purchase-returns/:id',
    auth: 'user',
    permission: 'returns.create',
    params: idParams,
    body: updatePurchaseReturnBody,
    idOf: 'purchase_return',
    async handler(ctx) {
      const { trx, tenant, body, params, user } = ctx;
      await lockDraft(trx, 'purchase_return', tenant.id, params.id);
      const before = (await getPurchaseReturn(trx, tenant.id, params.id, user))!;
      const vendorId = body.vendorId ?? before.vendor.id;
      const storeId = body.storeId ?? before.store.id;
      const purchaseId = body.purchaseId !== undefined ? body.purchaseId : (before.purchase?.id ?? null);
      await assertRefs(trx, tenant.id, 'vendor', [body.vendorId]);
      await assertRefs(trx, tenant.id, 'store', [body.storeId], { activeOnly: true });
      await checkPurchase(trx, tenant.id, purchaseId, vendorId);
      const lines = await resolveLines(
        trx,
        tenant.id,
        storeId,
        purchaseId,
        body.lines ??
          before.lines.map((l) => ({
            itemId: l.item.id,
            qty: l.qty,
            batchId: l.batch.id,
            purchaseLineId: l.purchaseLineId,
            creditAmount: l.creditAmount,
          })),
      );
      const set = {
        vendor_id: body.vendorId,
        store_id: body.storeId,
        return_date: body.returnDate,
        purchase_id: body.purchaseId,
        note: body.note,
      };
      const values = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
      if (Object.keys(values).length > 0)
        await trx
          .updateTable('purchase_return')
          .set(values)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      await writeLines(trx, tenant.id, params.id, lines);
      const purchaseReturn = (await getPurchaseReturn(trx, tenant.id, params.id, user))!;
      await ctx.audit({
        action: 'purchase_return.update',
        entityType: 'purchase_return',
        entityId: params.id,
        before,
        after: purchaseReturn,
      });
      return { purchaseReturn };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchase-returns/:id/post',
    auth: 'user',
    permission: 'returns.create',
    params: idParams,
    idOf: 'purchase_return',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, user } = ctx;
      if (!(await getPurchaseReturn(trx, tenant.id, params.id, user))) throw notFound();
      await postPurchaseReturn(engineCtx(ctx), params.id);
      return { purchaseReturn: (await getPurchaseReturn(trx, tenant.id, params.id, user))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchase-returns/:id/discard',
    auth: 'user',
    permission: 'returns.create',
    params: idParams,
    idOf: 'purchase_return',
    async handler(ctx) {
      const { trx, tenant, params, user } = ctx;
      await lockDraft(trx, 'purchase_return', tenant.id, params.id);
      await trx
        .updateTable('purchase_return')
        .set({ status: 'cancelled' })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      await ctx.audit({
        action: 'purchase_return.discard',
        entityType: 'purchase_return',
        entityId: params.id,
        before: { status: 'draft' },
        after: { status: 'cancelled' },
      });
      return { purchaseReturn: (await getPurchaseReturn(trx, tenant.id, params.id, user))! };
    },
  }),
  // Cancel a POSTED document: reversing movements dated today, reason required, number kept (D-106).
  route({
    method: 'POST',
    url: '/api/purchase-returns/:id/cancel',
    auth: 'user',
    permission: 'purchases.cancel',
    params: idParams,
    body: cancelPostedBody,
    idOf: 'purchase_return',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body, user } = ctx;
      if (!(await getPurchaseReturn(trx, tenant.id, params.id, user))) throw notFound();
      await cancelPurchaseReturn(engineCtx(ctx), params.id, body.reason);
      return { purchaseReturn: (await getPurchaseReturn(trx, tenant.id, params.id, user))! };
    },
  }),
];
