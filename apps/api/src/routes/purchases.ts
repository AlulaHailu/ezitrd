// Purchases = goods receipts (Phase 3). A draft holds lines and additional costs (freight, customs, ...);
// posting it (packages/stock-engine postPurchase) creates one batch per line at landed cost, updates the PO,
// fixes the vendor payable and takes an optional payment. Drafts are never deleted: "discard" cancels them.
import { sql, type TenantTx } from '@ezitrd/db';
import { cancelPurchase, postPurchase } from '@ezitrd/stock-engine';
import {
  createPurchaseBody,
  D,
  dec,
  docListQuery,
  money,
  cancelPostedBody,
  postPurchaseBody,
  round2,
  round4,
  unitCost,
  updatePurchaseBody,
  uuid,
  type CreatePurchaseBody,
  type Dec,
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
import { taxEnabled } from './items';
import { withholdingInfo } from './withholding';

const idParams = z.object({ id: uuid });

export async function getPurchase(trx: TenantTx, tenantId: string, id: string, user: CurrentUser | null) {
  const p = await trx
    .selectFrom('purchase')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!p) return null;
  const lines = await trx
    .selectFrom('purchase_line as l')
    .leftJoin('batch as b', (j) =>
      j.onRef('b.tenant_id', '=', 'l.tenant_id').onRef('b.id', '=', 'l.batch_id'),
    )
    .leftJoin('tax_rate as t', (j) =>
      j.onRef('t.tenant_id', '=', 'l.tenant_id').onRef('t.id', '=', 'l.tax_rate_id'),
    )
    .selectAll('l')
    .select(['b.batch_no', 't.name as tax_name', 't.rate_pct as tax_rate_pct'])
    .where('l.tenant_id', '=', tenantId)
    .where('l.purchase_id', '=', id)
    .orderBy('l.line_no')
    .orderBy('l.id')
    .execute();
  const costs = await trx
    .selectFrom('purchase_additional_cost')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('purchase_id', '=', id)
    .orderBy('id')
    .execute();
  const split = costs.length
    ? await trx
        .selectFrom('purchase_additional_cost_line')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where(
          'additional_cost_id',
          'in',
          costs.map((c) => c.id),
        )
        .execute()
    : [];
  const order = p.order_id
    ? await trx
        .selectFrom('purchase_order')
        .select(['id', 'number'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', p.order_id)
        .executeTakeFirst()
    : undefined;
  const vendors = await namesOf(trx, tenantId, 'vendor', [p.vendor_id]);
  const stores = await namesOf(trx, tenantId, 'store', [p.store_id]);
  const items = await itemsOf(
    trx,
    tenantId,
    lines.map((l) => l.item_id),
  );
  const taxLines = await trx
    .selectFrom('document_tax_line')
    .select(['kind', 'rate_pct', 'base_amount', 'tax_amount'])
    .where('tenant_id', '=', tenantId)
    .where('doc_type', '=', 'purchase')
    .where('doc_id', '=', id)
    .orderBy('rate_pct')
    .execute();
  const payments = await trx
    .selectFrom('payment_allocation as a')
    .innerJoin('payment as pm', (j) =>
      j.onRef('pm.tenant_id', '=', 'a.tenant_id').onRef('pm.id', '=', 'a.payment_id'),
    )
    .select(['pm.id', 'pm.number', 'pm.payment_date', 'pm.method', 'pm.reference', 'pm.status', 'a.amount'])
    .where('a.tenant_id', '=', tenantId)
    .where('a.purchase_id', '=', id)
    .orderBy('pm.payment_date')
    .orderBy('pm.number')
    .execute();
  const cost = canSeeCost(user);
  const isDraft = p.status === 'draft';
  const draftGoods = lines.reduce((s: Dec, l) => s.plus(l.line_total_base), new D(0));
  const draftCosts = costs.reduce((s: Dec, c) => s.plus(c.amount_base), new D(0));
  return {
    id: p.id,
    number: p.number,
    status: p.status,
    vendor: { id: p.vendor_id, name: vendors.get(p.vendor_id) ?? '' },
    store: { id: p.store_id, name: stores.get(p.store_id) ?? '' },
    order: order ? { id: order.id, number: order.number } : null,
    purchaseDate: p.purchase_date,
    dueDate: p.due_date,
    vendorInvoiceNo: p.vendor_invoice_no,
    currency: p.currency,
    exchangeRate: p.exchange_rate,
    note: p.note,
    // While a draft, totals are a preview from the saved lines; posting fixes them.
    goodsTotal: isDraft ? money(draftGoods) : p.goods_total,
    additionalCostTotal: isDraft ? money(draftCosts) : p.additional_cost_total,
    taxTotal: p.tax_total,
    vendorPayableTotal: p.vendor_payable_total,
    paidTotal: p.paid_total,
    creditedTotal: p.credited_total,
    outstanding:
      p.status === 'posted'
        ? money(dec(p.vendor_payable_total).minus(p.paid_total).minus(p.credited_total))
        : '0.00',
    paymentStatus: p.payment_status,
    taxLines: taxLines.map((t) => ({
      kind: t.kind,
      ratePct: t.rate_pct,
      base: t.base_amount,
      tax: t.tax_amount,
    })),
    payments: payments.map((x) => ({
      id: x.id,
      number: x.number,
      date: x.payment_date,
      method: x.method,
      reference: x.reference,
      status: x.status,
      amount: x.amount,
    })),
    /** D-123; null while tax is off or the purchase is not posted. */
    withholding: await withholdingInfo(trx, tenantId, 'purchase', id),
    postedAt: p.posted_at,
    createdAt: p.created_at,
    cancellation: await cancellationOf(trx, tenantId, p),
    lines: lines.map((l) => ({
      id: l.id,
      item: { id: l.item_id, ...(items.get(l.item_id) ?? { sku: '', name: '' }) },
      qty: l.qty,
      unitPrice: l.unit_price,
      unitPriceBase: l.unit_price_base,
      lineTotalBase: l.line_total_base,
      orderLineId: l.order_line_id,
      taxRate: l.tax_rate_id
        ? { id: l.tax_rate_id, name: l.tax_name ?? '', ratePct: l.tax_rate_pct ?? '0' }
        : null,
      taxAmount: l.tax_amount,
      batch: l.batch_id ? { id: l.batch_id, batchNo: l.batch_no } : null,
      ...(cost
        ? { allocatedAdditionalCost: l.allocated_additional_cost, landedUnitCost: l.landed_unit_cost }
        : {}),
    })),
    costs: costs.map((c) => {
      const amounts =
        c.allocation_method === 'manual'
          ? lines.map((l) => split.find((s) => s.additional_cost_id === c.id && s.purchase_line_id === l.id))
          : null;
      return {
        id: c.id,
        kind: c.kind,
        description: c.description,
        amount: c.amount_base,
        method: c.allocation_method,
        payableToVendor: c.payable_to_vendor,
        manualAmounts: amounts ? amounts.map((s) => (s ? s.amount_base : '0.00')) : null,
      };
    }),
  };
}

type Content = Pick<CreatePurchaseBody, 'lines' | 'costs'>;
type CostInput = NonNullable<CreatePurchaseBody['costs']>[number];

/** Replace the lines and additional costs of a draft (all of them, every save). */
async function writeContent(
  trx: TenantTx,
  tenantId: string,
  purchaseId: string,
  rate: string,
  content: Content,
): Promise<void> {
  const costs = content.costs ?? [];
  for (const c of costs) {
    if (c.method === 'manual' && c.manualAmounts?.length !== content.lines.length)
      throw badRequest('Manual split: enter one amount for each line', { field: 'costs' });
    if (c.method !== 'manual' && c.manualAmounts && c.manualAmounts.length > 0)
      throw badRequest('Amounts per line are only used with the manual split', { field: 'costs' });
  }
  const oldCosts = await trx
    .selectFrom('purchase_additional_cost')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('purchase_id', '=', purchaseId)
    .execute();
  if (oldCosts.length > 0)
    await trx
      .deleteFrom('purchase_additional_cost_line')
      .where('tenant_id', '=', tenantId)
      .where(
        'additional_cost_id',
        'in',
        oldCosts.map((c) => c.id),
      )
      .execute();
  await trx
    .deleteFrom('purchase_additional_cost')
    .where('tenant_id', '=', tenantId)
    .where('purchase_id', '=', purchaseId)
    .execute();
  await trx
    .deleteFrom('purchase_line')
    .where('tenant_id', '=', tenantId)
    .where('purchase_id', '=', purchaseId)
    .execute();

  // Tax on only (input VAT, D-114a): omitted = the item's tax rate, null = none. Tax off = never a rate.
  const tax = await taxEnabled(trx, tenantId);
  if (!tax && content.lines.some((l) => l.taxRateId))
    throw badRequest('Taxes are turned off in Settings.', { field: 'lines' });
  await assertRefs(
    trx,
    tenantId,
    'tax_rate',
    content.lines.map((l) => l.taxRateId),
    { activeOnly: true },
  );
  const itemRates = new Map<string, string | null>();
  if (tax && content.lines.length > 0) {
    const rows = await trx
      .selectFrom('item')
      .select(['id', 'tax_rate_id'])
      .where('tenant_id', '=', tenantId)
      .where(
        'id',
        'in',
        content.lines.map((l) => l.itemId),
      )
      .execute();
    for (const r of rows) itemRates.set(r.id, r.tax_rate_id);
  }

  const lineIds: string[] = [];
  for (const [i, l] of content.lines.entries()) {
    const r = await trx
      .insertInto('purchase_line')
      .values({
        tenant_id: tenantId,
        purchase_id: purchaseId,
        item_id: l.itemId,
        qty: l.qty,
        unit_price: l.unitPrice,
        // Preview in ETB; postPurchase recomputes both from qty, price and rate.
        unit_price_base: unitCost(round4(dec(l.unitPrice).times(rate))),
        line_total_base: money(round2(dec(l.qty).times(l.unitPrice).times(rate))),
        order_line_id: l.orderLineId ?? null,
        tax_rate_id: tax
          ? l.taxRateId !== undefined
            ? l.taxRateId
            : (itemRates.get(l.itemId) ?? null)
          : null,
        line_no: i + 1,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    lineIds.push(r.id);
  }
  for (const c of costs) {
    const ac = await trx
      .insertInto('purchase_additional_cost')
      .values({
        tenant_id: tenantId,
        purchase_id: purchaseId,
        kind: c.kind,
        description: c.description ?? null,
        amount_base: c.amount,
        allocation_method: c.method,
        payable_to_vendor: c.payableToVendor,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (c.method === 'manual') {
      for (const [i, amount] of c.manualAmounts!.entries()) {
        await trx
          .insertInto('purchase_additional_cost_line')
          .values({
            tenant_id: tenantId,
            additional_cost_id: ac.id,
            purchase_line_id: lineIds[i]!,
            amount_base: amount,
          })
          .execute();
      }
    }
  }
}

/** Checks every id in the body belongs to this tenant (and order lines to that order). */
async function checkRefs(
  trx: TenantTx,
  tenantId: string,
  b: { vendorId?: string; storeId?: string; orderId?: string | null; lines?: CreatePurchaseBody['lines'] },
  orderId: string | null,
) {
  await assertRefs(trx, tenantId, 'vendor', [b.vendorId], { activeOnly: true });
  await assertRefs(trx, tenantId, 'store', [b.storeId], { activeOnly: true });
  await assertRefs(trx, tenantId, 'purchase_order', [b.orderId]);
  const lines = b.lines ?? [];
  await assertRefs(
    trx,
    tenantId,
    'item',
    lines.map((l) => l.itemId),
    { activeOnly: true },
  );
  const orderLineIds = lines.map((l) => l.orderLineId).filter((x): x is string => !!x);
  if (orderLineIds.length === 0) return;
  if (!orderId) throw badRequest('Order lines given without an order', { field: 'lines' });
  const found = await trx
    .selectFrom('purchase_order_line')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('order_id', '=', orderId)
    .where('id', 'in', orderLineIds)
    .execute();
  if (found.length !== new Set(orderLineIds).size)
    throw badRequest('Unknown purchase order line', { field: 'lines' });
}

function checkCurrency(currency: string, rate: string) {
  if (currency === 'ETB' && !dec(rate).eq(1))
    throw badRequest('Exchange rate for ETB must be 1', { field: 'exchangeRate' });
}

export const purchaseRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/purchases',
    auth: 'user',
    permission: 'purchases.view',
    query: docListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('purchase as p')
        .innerJoin('vendor as v', (j) =>
          j.onRef('v.tenant_id', '=', 'p.tenant_id').onRef('v.id', '=', 'p.vendor_id'),
        )
        .innerJoin('store as s', (j) =>
          j.onRef('s.tenant_id', '=', 'p.tenant_id').onRef('s.id', '=', 'p.store_id'),
        )
        .where('p.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('p.status', '=', query.status);
      if (query.q) {
        const pat = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([
            eb(sql`lower(coalesce(p.number, ''))`, 'like', pat),
            eb(sql`lower(v.name)`, 'like', pat),
            eb(sql`lower(coalesce(p.vendor_invoice_no, ''))`, 'like', pat),
          ]),
        );
      }
      const rows = await q
        .select([
          'p.id',
          'p.number',
          'p.status',
          'p.purchase_date',
          'p.due_date',
          'p.currency',
          'p.vendor_invoice_no',
          'p.vendor_payable_total',
          'p.paid_total',
          'p.payment_status',
          'v.id as vendor_id',
          'v.name as vendor_name',
          's.id as store_id',
          's.name as store_name',
        ])
        .select(
          sql<string>`(SELECT coalesce(sum(l.line_total_base), 0) FROM purchase_line l
                        WHERE l.tenant_id = p.tenant_id AND l.purchase_id = p.id)`.as('goods_total'),
        )
        .orderBy('p.purchase_date', 'desc')
        .orderBy('p.created_at', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        purchases: rows.map((r) => ({
          id: r.id,
          number: r.number,
          status: r.status,
          purchaseDate: r.purchase_date,
          dueDate: r.due_date,
          currency: r.currency,
          vendorInvoiceNo: r.vendor_invoice_no,
          vendor: { id: r.vendor_id, name: r.vendor_name },
          store: { id: r.store_id, name: r.store_name },
          goodsTotal: money(r.goods_total),
          vendorPayableTotal: r.vendor_payable_total,
          paidTotal: r.paid_total,
          paymentStatus: r.payment_status,
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/purchases/:id',
    auth: 'user',
    permission: 'purchases.view',
    params: idParams,
    idOf: 'purchase',
    async handler({ trx, tenant, params, user }) {
      const p = await getPurchase(trx, tenant.id, params.id, user);
      if (!p) throw notFound();
      return { purchase: p };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchases',
    auth: 'user',
    permission: 'purchases.create',
    body: createPurchaseBody,
    async handler(ctx) {
      const { trx, tenant, body, user } = ctx;
      const currency = body.currency ?? 'ETB';
      const rate = body.exchangeRate ?? '1';
      checkCurrency(currency, rate);
      await checkRefs(trx, tenant.id, body, body.orderId ?? null);
      const p = await trx
        .insertInto('purchase')
        .values({
          tenant_id: tenant.id,
          vendor_id: body.vendorId,
          store_id: body.storeId,
          purchase_date: body.purchaseDate,
          // Default due date: purchase date + the vendor's payment terms.
          due_date:
            body.dueDate ??
            sql<string>`(SELECT ${body.purchaseDate}::date + payment_terms_days FROM vendor
                          WHERE tenant_id = ${tenant.id} AND id = ${body.vendorId})`,
          vendor_invoice_no: body.vendorInvoiceNo ?? null,
          currency,
          exchange_rate: rate,
          order_id: body.orderId ?? null,
          note: body.note ?? null,
          created_by: user!.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeContent(trx, tenant.id, p.id, rate, body);
      const purchase = (await getPurchase(trx, tenant.id, p.id, user))!;
      await ctx.audit({ action: 'purchase.create', entityType: 'purchase', entityId: p.id, after: purchase });
      ctx.reply.code(201);
      return { purchase };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/purchases/:id',
    auth: 'user',
    permission: 'purchases.create',
    params: idParams,
    body: updatePurchaseBody,
    idOf: 'purchase',
    async handler(ctx) {
      const { trx, tenant, body, params, user } = ctx;
      await lockDraft(trx, 'purchase', tenant.id, params.id);
      const before = (await getPurchase(trx, tenant.id, params.id, user))!;
      const currency = body.currency ?? before.currency;
      const rate = body.exchangeRate ?? before.exchangeRate;
      checkCurrency(currency, rate);
      const orderId = body.orderId !== undefined ? body.orderId : (before.order?.id ?? null);
      const lines =
        body.lines ??
        before.lines.map((l) => ({
          itemId: l.item.id,
          qty: l.qty,
          unitPrice: l.unitPrice,
          orderLineId: l.orderLineId,
        }));
      await checkRefs(trx, tenant.id, { ...body, lines }, orderId);
      const set = {
        vendor_id: body.vendorId,
        store_id: body.storeId,
        purchase_date: body.purchaseDate,
        due_date: body.dueDate,
        vendor_invoice_no: body.vendorInvoiceNo,
        currency: body.currency,
        exchange_rate: body.exchangeRate,
        order_id: body.orderId,
        note: body.note,
      };
      const values = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
      if (Object.keys(values).length > 0)
        await trx
          .updateTable('purchase')
          .set(values)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      if (body.lines || body.costs || body.exchangeRate) {
        const costs =
          body.costs ??
          before.costs.map((c) => ({
            kind: c.kind as CostInput['kind'],
            description: c.description,
            amount: c.amount,
            method: c.method as CostInput['method'],
            payableToVendor: c.payableToVendor,
            manualAmounts: c.manualAmounts ?? undefined,
          }));
        await writeContent(trx, tenant.id, params.id, rate, { lines, costs });
      }
      const purchase = (await getPurchase(trx, tenant.id, params.id, user))!;
      await ctx.audit({
        action: 'purchase.update',
        entityType: 'purchase',
        entityId: params.id,
        before,
        after: purchase,
      });
      return { purchase };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchases/:id/post',
    auth: 'user',
    permission: 'purchases.create',
    params: idParams,
    body: postPurchaseBody,
    idOf: 'purchase',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body, user } = ctx;
      if (!(await getPurchase(trx, tenant.id, params.id, user))) throw notFound();
      if (body.payment && !user!.permissions.has('payments.record'))
        throw badRequest('You may receive goods but not record a payment', { field: 'payment' });
      await postPurchase(engineCtx(ctx), params.id, {
        payment: body.payment ? { ...body.payment } : undefined,
      });
      return { purchase: (await getPurchase(trx, tenant.id, params.id, user))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/purchases/:id/discard',
    auth: 'user',
    permission: 'purchases.create',
    params: idParams,
    idOf: 'purchase',
    async handler(ctx) {
      const { trx, tenant, params, user } = ctx;
      await lockDraft(trx, 'purchase', tenant.id, params.id);
      await trx
        .updateTable('purchase')
        .set({ status: 'cancelled' })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      await ctx.audit({
        action: 'purchase.discard',
        entityType: 'purchase',
        entityId: params.id,
        before: { status: 'draft' },
        after: { status: 'cancelled' },
      });
      return { purchase: (await getPurchase(trx, tenant.id, params.id, user))! };
    },
  }),
  // Cancel a POSTED document: reversing movements dated today, reason required, number kept (D-106).
  route({
    method: 'POST',
    url: '/api/purchases/:id/cancel',
    auth: 'user',
    permission: 'purchases.cancel',
    params: idParams,
    body: cancelPostedBody,
    idOf: 'purchase',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body, user } = ctx;
      if (!(await getPurchase(trx, tenant.id, params.id, user))) throw notFound();
      await cancelPurchase(engineCtx(ctx), params.id, body.reason);
      return { purchase: (await getPurchase(trx, tenant.id, params.id, user))! };
    },
  }),
];
