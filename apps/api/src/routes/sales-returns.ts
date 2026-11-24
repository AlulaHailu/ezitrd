// Sales returns (Phase 4, D-113): a credit note against ONE posted sale. Each line names a line of that sale;
// price, discount and tax rate are copied from it. Posting (packages/stock-engine postSalesReturn) puts restocked
// goods back at their original cost, credits the customer and settles what the sale still owes first.
// Posted returns are never cancelled (e-invoice rule); drafts are discarded.
import { sql, type TenantTx } from '@ezitrd/db';
import { postSalesReturn } from '@ezitrd/stock-engine';
import {
  createSalesReturnBody,
  D,
  dec,
  docListQuery,
  money,
  qty as fmtQty,
  round2,
  updateSalesReturnBody,
  uuid,
  type CreateSalesReturnBody,
  type Dec,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { assertRefs, engineCtx, itemsOf, lockDraft, namesOf } from '../services/documents';
import { likePattern } from '../services/list';

const idParams = z.object({ id: uuid });

/** Quantity already returned per sale line by POSTED returns (optionally leaving one return out). */
async function returnedSoFar(trx: TenantTx, tenantId: string, saleId: string, exceptReturnId?: string) {
  const { rows } = await sql<{ sale_line_id: string; q: string }>`
    SELECT l.sale_line_id, sum(l.qty)::text AS q
    FROM sales_return_line l JOIN sales_return r ON r.tenant_id = l.tenant_id AND r.id = l.return_id
    WHERE l.tenant_id = ${tenantId} AND r.sale_id = ${saleId} AND r.status = 'posted'
      ${exceptReturnId ? sql`AND r.id <> ${exceptReturnId}` : sql``}
    GROUP BY l.sale_line_id`.execute(trx);
  return new Map(rows.map((r) => [r.sale_line_id, dec(r.q)]));
}

export async function getSalesReturn(trx: TenantTx, tenantId: string, id: string) {
  const r = await trx
    .selectFrom('sales_return')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!r) return null;
  const lines = await trx
    .selectFrom('sales_return_line as l')
    .leftJoin('sale_line as sl', (j) =>
      j.onRef('sl.tenant_id', '=', 'l.tenant_id').onRef('sl.id', '=', 'l.sale_line_id'),
    )
    .selectAll('l')
    .select(['sl.qty as sold_qty'])
    .where('l.tenant_id', '=', tenantId)
    .where('l.return_id', '=', id)
    .orderBy('l.line_no')
    .orderBy('l.id')
    .execute();
  const sale = r.sale_id
    ? await trx
        .selectFrom('sale')
        .select(['id', 'number', 'sale_date'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', r.sale_id)
        .executeTakeFirst()
    : undefined;
  const already = r.sale_id ? await returnedSoFar(trx, tenantId, r.sale_id, r.id) : new Map<string, Dec>();
  const items = await itemsOf(
    trx,
    tenantId,
    lines.map((l) => l.item_id),
  );
  const customers = await namesOf(trx, tenantId, 'customer', [r.customer_id]);
  const stores = await namesOf(trx, tenantId, 'store', [r.store_id]);
  const isDraft = r.status === 'draft';
  const net = (l: (typeof lines)[number]) =>
    round2(dec(l.qty).times(l.unit_price).times(new D(100).minus(l.discount_pct)).dividedBy(100));
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    customer: { id: r.customer_id, name: customers.get(r.customer_id) ?? '' },
    store: { id: r.store_id, name: stores.get(r.store_id) ?? '' },
    sale: sale ? { id: sale.id, number: sale.number, saleDate: sale.sale_date } : null,
    returnDate: r.return_date,
    note: r.note,
    // Draft: preview without tax. Posted: the credit note's real amounts.
    subtotal: isDraft ? money(lines.reduce((s: Dec, l) => s.plus(net(l)), new D(0))) : r.subtotal,
    taxTotal: r.tax_total,
    creditTotal: r.credit_total,
    appliedTotal: r.applied_total,
    onAccount: money(dec(r.credit_total).minus(r.applied_total)),
    createdAt: r.created_at,
    lines: lines.map((l) => ({
      id: l.id,
      saleLineId: l.sale_line_id,
      item: { id: l.item_id, ...(items.get(l.item_id) ?? { sku: '', name: '' }) },
      qty: l.qty,
      soldQty: l.sold_qty,
      // What can still be returned on that sale line, not counting this return.
      returnable:
        l.sold_qty && l.sale_line_id
          ? fmtQty(dec(l.sold_qty).minus(already.get(l.sale_line_id) ?? '0'))
          : null,
      restock: l.restock,
      unitPrice: l.unit_price,
      discountPct: l.discount_pct,
      lineTotal: isDraft ? money(net(l)) : l.line_total,
      taxAmount: l.tax_amount,
    })),
  };
}

type LineInput = CreateSalesReturnBody['lines'][number];

/** Replace the lines; each must be a line of the sale. Price, discount and rate are copied from it. */
async function writeLines(
  trx: TenantTx,
  tenantId: string,
  returnId: string,
  saleId: string,
  lines: LineInput[],
) {
  const ids = [...new Set(lines.map((l) => l.saleLineId))];
  const saleLines = await trx
    .selectFrom('sale_line')
    .select(['id', 'item_id', 'unit_price', 'discount_pct', 'tax_rate_id'])
    .where('tenant_id', '=', tenantId)
    .where('sale_id', '=', saleId)
    .where('id', 'in', ids)
    .execute();
  if (saleLines.length !== ids.length) throw badRequest('Unknown sale line', { field: 'lines' });
  const byId = new Map(saleLines.map((l) => [l.id, l]));
  await trx
    .deleteFrom('sales_return_line')
    .where('tenant_id', '=', tenantId)
    .where('return_id', '=', returnId)
    .execute();
  for (const [i, l] of lines.entries()) {
    const sl = byId.get(l.saleLineId)!;
    await trx
      .insertInto('sales_return_line')
      .values({
        tenant_id: tenantId,
        return_id: returnId,
        sale_line_id: sl.id,
        item_id: sl.item_id,
        qty: l.qty,
        restock: l.restock,
        unit_price: sl.unit_price,
        discount_pct: sl.discount_pct,
        tax_rate_id: sl.tax_rate_id,
        line_no: i + 1,
      })
      .execute();
  }
}

export const salesReturnRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/sales-returns',
    auth: 'user',
    permission: 'sales.view',
    query: docListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('sales_return as r')
        .innerJoin('customer as c', (j) =>
          j.onRef('c.tenant_id', '=', 'r.tenant_id').onRef('c.id', '=', 'r.customer_id'),
        )
        .leftJoin('sale as s', (j) =>
          j.onRef('s.tenant_id', '=', 'r.tenant_id').onRef('s.id', '=', 'r.sale_id'),
        )
        .where('r.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('r.status', '=', query.status);
      if (query.q) {
        const pat = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([
            eb(sql`lower(coalesce(r.number, ''))`, 'like', pat),
            eb(sql`lower(coalesce(s.number, ''))`, 'like', pat),
            eb(sql`lower(c.name)`, 'like', pat),
          ]),
        );
      }
      const rows = await q
        .select([
          'r.id',
          'r.number',
          'r.status',
          'r.return_date',
          'r.credit_total',
          'c.id as customer_id',
          'c.name as customer_name',
          's.id as sale_id',
          's.number as sale_number',
        ])
        .orderBy('r.return_date', 'desc')
        .orderBy('r.created_at', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        salesReturns: rows.map((r) => ({
          id: r.id,
          number: r.number,
          status: r.status,
          returnDate: r.return_date,
          creditTotal: r.credit_total,
          customer: { id: r.customer_id, name: r.customer_name },
          sale: r.sale_id ? { id: r.sale_id, number: r.sale_number } : null,
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/sales-returns/:id',
    auth: 'user',
    permission: 'sales.view',
    params: idParams,
    idOf: 'sales_return',
    async handler({ trx, tenant, params }) {
      const r = await getSalesReturn(trx, tenant.id, params.id);
      if (!r) throw notFound();
      return { salesReturn: r };
    },
  }),

  route({
    method: 'POST',
    url: '/api/sales-returns',
    auth: 'user',
    permission: 'returns.create',
    body: createSalesReturnBody,
    async handler(ctx) {
      const { trx, tenant, body, user } = ctx;
      await assertRefs(trx, tenant.id, 'sale', [body.saleId]);
      await assertRefs(trx, tenant.id, 'store', [body.storeId], { activeOnly: true });
      const sale = await trx
        .selectFrom('sale')
        .select(['id', 'status', 'customer_id', 'store_id'])
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', body.saleId)
        .executeTakeFirstOrThrow();
      if (sale.status !== 'posted')
        throw badRequest('Only a posted sale can be returned', { field: 'saleId' });
      const r = await trx
        .insertInto('sales_return')
        .values({
          tenant_id: tenant.id,
          sale_id: sale.id,
          customer_id: sale.customer_id,
          store_id: body.storeId ?? sale.store_id,
          return_date: body.returnDate,
          note: body.note ?? null,
          created_by: user!.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeLines(trx, tenant.id, r.id, sale.id, body.lines);
      const salesReturn = (await getSalesReturn(trx, tenant.id, r.id))!;
      await ctx.audit({
        action: 'sales_return.create',
        entityType: 'sales_return',
        entityId: r.id,
        after: salesReturn,
      });
      ctx.reply.code(201);
      return { salesReturn };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/sales-returns/:id',
    auth: 'user',
    permission: 'returns.create',
    params: idParams,
    body: updateSalesReturnBody,
    idOf: 'sales_return',
    async handler(ctx) {
      const { trx, tenant, body, params } = ctx;
      await lockDraft(trx, 'sales_return', tenant.id, params.id);
      await assertRefs(trx, tenant.id, 'store', [body.storeId], { activeOnly: true });
      const before = (await getSalesReturn(trx, tenant.id, params.id))!;
      const set = { store_id: body.storeId, return_date: body.returnDate, note: body.note };
      const values = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
      if (Object.keys(values).length > 0)
        await trx
          .updateTable('sales_return')
          .set(values)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      if (body.lines) await writeLines(trx, tenant.id, params.id, before.sale!.id, body.lines);
      const salesReturn = (await getSalesReturn(trx, tenant.id, params.id))!;
      await ctx.audit({
        action: 'sales_return.update',
        entityType: 'sales_return',
        entityId: params.id,
        before,
        after: salesReturn,
      });
      return { salesReturn };
    },
  }),

  route({
    method: 'POST',
    url: '/api/sales-returns/:id/post',
    auth: 'user',
    permission: 'returns.create',
    params: idParams,
    idOf: 'sales_return',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      if (!(await getSalesReturn(trx, tenant.id, params.id))) throw notFound();
      await postSalesReturn(engineCtx(ctx), params.id);
      return { salesReturn: (await getSalesReturn(trx, tenant.id, params.id))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/sales-returns/:id/discard',
    auth: 'user',
    permission: 'returns.create',
    params: idParams,
    idOf: 'sales_return',
    async handler(ctx) {
      const { trx, tenant, params } = ctx;
      await lockDraft(trx, 'sales_return', tenant.id, params.id);
      await trx
        .updateTable('sales_return')
        .set({ status: 'cancelled' })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      await ctx.audit({
        action: 'sales_return.discard',
        entityType: 'sales_return',
        entityId: params.id,
        before: { status: 'draft' },
        after: { status: 'cancelled' },
      });
      return { salesReturn: (await getSalesReturn(trx, tenant.id, params.id))! };
    },
  }),
];
