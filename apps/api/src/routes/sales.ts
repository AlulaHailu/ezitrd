// Sales (Phase 4). A draft holds lines; posting it (packages/stock-engine postSale) takes stock FIFO, fixes
// COGS, tax lines, totals and the number, runs credit control and takes the payment of a cash sale (or an
// optional part payment of a credit sale). Drafts are never deleted: "discard" cancels them. Posted sales are
// never cancelled: a wrong sale is corrected by a sales return (D-113).
//
// Prices (D-118): the customer's price for an item is its customer-group price, else the item's default price
// (then the group's discount % is the default line discount). Without sales.override_price a line must use
// exactly that price and discount; omitted values are filled in.
import { sql, type TenantTx } from '@ezitrd/db';
import { postSale } from '@ezitrd/stock-engine';
import {
  createSaleBody,
  D,
  dec,
  docListQuery,
  money,
  postSaleBody,
  priceQuery,
  round2,
  updateSaleBody,
  uuid,
  type CreateSaleBody,
  type Dec,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, forbidden, notFound } from '../http/errors';
import { route, type CurrentUser, type RouteDef } from '../http/route';
import { assertRefs, canSeeCost, engineCtx, itemsOf, lockDraft, namesOf } from '../services/documents';
import { likePattern } from '../services/list';
import { taxEnabled } from './items';
import { withholdingInfo } from './withholding';

const idParams = z.object({ id: uuid });

export interface ResolvedPrice {
  price: string; // 2 dp, like sale_line.unit_price
  discountPct: string; // 2 dp
  source: 'group' | 'default';
  taxRateId: string | null; // the item's default rate (null when tax is off)
}

/** The customer's price per item (D-118). Unknown / other tenants' items are simply missing from the map. */
export async function resolvePrices(
  trx: TenantTx,
  tenantId: string,
  customerId: string,
  itemIds: string[],
): Promise<Map<string, ResolvedPrice>> {
  const want = [...new Set(itemIds)];
  if (want.length === 0) return new Map();
  const tax = await taxEnabled(trx, tenantId);
  const { rows } = await sql<{
    id: string;
    default_price: string;
    tax_rate_id: string | null;
    group_price: string | null;
    group_discount: string | null;
  }>`
    SELECT i.id, i.default_sale_price::text AS default_price, i.tax_rate_id,
           gp.price::text AS group_price, g.discount_pct::text AS group_discount
    FROM item i
    LEFT JOIN customer c ON c.tenant_id = i.tenant_id AND c.id = ${customerId}
    LEFT JOIN customer_group g ON g.tenant_id = c.tenant_id AND g.id = c.group_id
    LEFT JOIN customer_group_price gp ON gp.tenant_id = i.tenant_id AND gp.group_id = c.group_id AND gp.item_id = i.id
    WHERE i.tenant_id = ${tenantId} AND i.id = ANY(${want}::uuid[])`.execute(trx);
  return new Map(
    rows.map((r) => [
      r.id,
      r.group_price !== null
        ? {
            price: money(r.group_price),
            discountPct: '0.00',
            source: 'group' as const,
            taxRateId: tax ? r.tax_rate_id : null,
          }
        : {
            price: money(r.default_price),
            discountPct: dec(r.group_discount ?? '0').toFixed(2),
            source: 'default' as const,
            taxRateId: tax ? r.tax_rate_id : null,
          },
    ]),
  );
}

export async function getSale(trx: TenantTx, tenantId: string, id: string, user: CurrentUser | null) {
  const s = await trx
    .selectFrom('sale')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!s) return null;
  const lines = await trx
    .selectFrom('sale_line as l')
    .leftJoin('tax_rate as t', (j) =>
      j.onRef('t.tenant_id', '=', 'l.tenant_id').onRef('t.id', '=', 'l.tax_rate_id'),
    )
    .selectAll('l')
    .select(['t.name as tax_name', 't.rate_pct as tax_rate_pct'])
    .where('l.tenant_id', '=', tenantId)
    .where('l.sale_id', '=', id)
    .orderBy('l.line_no')
    .orderBy('l.id')
    .execute();
  const items = await itemsOf(
    trx,
    tenantId,
    lines.map((l) => l.item_id),
  );
  const customers = await namesOf(trx, tenantId, 'customer', [s.customer_id]);
  const stores = await namesOf(trx, tenantId, 'store', [s.store_id]);
  const taxLines = await trx
    .selectFrom('document_tax_line')
    .select(['kind', 'rate_pct', 'base_amount', 'tax_amount', 'tax_rate_id'])
    .where('tenant_id', '=', tenantId)
    .where('doc_type', '=', 'sale')
    .where('doc_id', '=', id)
    .orderBy('rate_pct')
    .execute();
  const payments = await trx
    .selectFrom('payment_allocation as a')
    .innerJoin('payment as p', (j) =>
      j.onRef('p.tenant_id', '=', 'a.tenant_id').onRef('p.id', '=', 'a.payment_id'),
    )
    .select(['p.id', 'p.number', 'p.payment_date', 'p.method', 'p.reference', 'p.status', 'a.amount'])
    .where('a.tenant_id', '=', tenantId)
    .where('a.sale_id', '=', id)
    .orderBy('p.payment_date')
    .orderBy('p.number')
    .execute();
  const returns = await trx
    .selectFrom('sales_return')
    .select(['id', 'number', 'status', 'return_date', 'credit_total', 'applied_total'])
    .where('tenant_id', '=', tenantId)
    .where('sale_id', '=', id)
    .where('status', '=', 'posted')
    .orderBy('return_date')
    .execute();
  const cost = canSeeCost(user);
  const isDraft = s.status === 'draft';
  // Draft totals are a preview without tax; posting computes the real amounts (D-104).
  const net = (l: (typeof lines)[number]) =>
    round2(dec(l.qty).times(l.unit_price).times(new D(100).minus(l.discount_pct)).dividedBy(100));
  const draftNet = lines.reduce((sum: Dec, l) => sum.plus(net(l)), new D(0));
  const grand = isDraft ? draftNet : dec(s.grand_total);
  const outstanding = isDraft ? new D(0) : grand.minus(s.paid_total).minus(s.credited_total);
  return {
    id: s.id,
    number: s.number,
    status: s.status,
    paymentType: s.payment_type,
    customer: { id: s.customer_id, name: customers.get(s.customer_id) ?? '' },
    store: { id: s.store_id, name: stores.get(s.store_id) ?? '' },
    saleDate: s.sale_date,
    dueDate: s.due_date,
    note: s.note,
    subtotal: isDraft
      ? money(lines.reduce((sum: Dec, l) => sum.plus(round2(dec(l.qty).times(l.unit_price))), new D(0)))
      : s.subtotal,
    discountTotal: s.discount_total,
    taxTotal: s.tax_total,
    grandTotal: money(grand),
    paidTotal: s.paid_total,
    creditedTotal: s.credited_total,
    outstanding: money(outstanding),
    paymentStatus: s.payment_status,
    postedAt: s.posted_at,
    createdAt: s.created_at,
    ...(cost
      ? {
          cogsTotal: s.cogs_total,
          margin: isDraft ? null : money(dec(s.grand_total).minus(s.tax_total).minus(s.cogs_total)),
        }
      : {}),
    taxLines: taxLines.map((t) => ({
      kind: t.kind,
      ratePct: t.rate_pct,
      base: t.base_amount,
      tax: t.tax_amount,
    })),
    payments: payments.map((p) => ({
      id: p.id,
      number: p.number,
      date: p.payment_date,
      method: p.method,
      reference: p.reference,
      status: p.status,
      amount: p.amount,
    })),
    /** D-123; null while tax is off or the sale is not posted. */
    withholding: await withholdingInfo(trx, tenantId, 'sale', id),
    returns: returns.map((r) => ({
      id: r.id,
      number: r.number,
      date: r.return_date,
      creditTotal: r.credit_total,
      appliedTotal: r.applied_total,
    })),
    lines: lines.map((l) => ({
      id: l.id,
      item: { id: l.item_id, ...(items.get(l.item_id) ?? { sku: '', name: '' }) },
      qty: l.qty,
      unitPrice: l.unit_price,
      discountPct: l.discount_pct,
      taxRate: l.tax_rate_id
        ? { id: l.tax_rate_id, name: l.tax_name ?? '', ratePct: l.tax_rate_pct ?? '0' }
        : null,
      lineTotal: isDraft ? money(net(l)) : l.line_total,
      taxAmount: l.tax_amount,
      ...(cost ? { cogs: l.cogs } : {}),
    })),
  };
}

type LineInput = CreateSaleBody['lines'][number];

/** Fill in prices / discounts / tax rates, enforce sales.override_price and tax-off, then replace the lines. */
async function writeLines(
  trx: TenantTx,
  tenantId: string,
  saleId: string,
  customerId: string,
  lines: LineInput[],
  user: CurrentUser,
): Promise<void> {
  const tax = await taxEnabled(trx, tenantId);
  if (!tax && lines.some((l) => l.taxRateId))
    throw badRequest('Taxes are turned off in Settings.', { field: 'lines' });
  await assertRefs(
    trx,
    tenantId,
    'tax_rate',
    lines.map((l) => l.taxRateId),
    { activeOnly: true },
  );
  const prices = await resolvePrices(
    trx,
    tenantId,
    customerId,
    lines.map((l) => l.itemId),
  );
  const mayOverride = user.permissions.has('sales.override_price');
  await trx.deleteFrom('sale_line').where('tenant_id', '=', tenantId).where('sale_id', '=', saleId).execute();
  for (const [i, l] of lines.entries()) {
    const p = prices.get(l.itemId)!;
    const price = l.unitPrice ?? p.price;
    const discount = l.discountPct ?? p.discountPct;
    if (!mayOverride && (!dec(price).equals(p.price) || !dec(discount).equals(p.discountPct)))
      throw forbidden('You may not change prices or discounts on a sale.');
    const net = round2(dec(l.qty).times(price).times(new D(100).minus(discount)).dividedBy(100));
    await trx
      .insertInto('sale_line')
      .values({
        tenant_id: tenantId,
        sale_id: saleId,
        item_id: l.itemId,
        qty: l.qty,
        unit_price: price,
        discount_pct: discount,
        tax_rate_id: tax ? (l.taxRateId !== undefined ? l.taxRateId : p.taxRateId) : null,
        line_total: money(net), // preview; postSale recomputes
        line_no: i + 1,
      })
      .execute();
  }
}

async function checkRefs(
  trx: TenantTx,
  tenantId: string,
  b: { customerId?: string; storeId?: string; lines?: LineInput[] },
) {
  await assertRefs(trx, tenantId, 'customer', [b.customerId], { activeOnly: true });
  await assertRefs(trx, tenantId, 'store', [b.storeId], { activeOnly: true });
  await assertRefs(
    trx,
    tenantId,
    'item',
    (b.lines ?? []).map((l) => l.itemId),
    { activeOnly: true },
  );
}

/** Credit sale: due date given, else sale date + the customer's payment terms. Cash sale: no due date. */
async function dueDateFor(
  trx: TenantTx,
  tenantId: string,
  paymentType: string,
  saleDate: string,
  customerId: string,
  given: string | null | undefined,
): Promise<string | null> {
  if (paymentType === 'cash') return null;
  if (given) return given;
  const { rows } = await sql<{ d: string }>`
    SELECT (${saleDate}::date + payment_terms_days)::text AS d FROM customer
    WHERE tenant_id = ${tenantId} AND id = ${customerId}`.execute(trx);
  return rows[0]?.d ?? saleDate;
}

export const saleRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/sales',
    auth: 'user',
    permission: 'sales.view',
    query: docListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('sale as s')
        .innerJoin('customer as c', (j) =>
          j.onRef('c.tenant_id', '=', 's.tenant_id').onRef('c.id', '=', 's.customer_id'),
        )
        .innerJoin('store as st', (j) =>
          j.onRef('st.tenant_id', '=', 's.tenant_id').onRef('st.id', '=', 's.store_id'),
        )
        .where('s.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('s.status', '=', query.status);
      if (query.q) {
        const pat = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([eb(sql`lower(coalesce(s.number, ''))`, 'like', pat), eb(sql`lower(c.name)`, 'like', pat)]),
        );
      }
      const rows = await q
        .select([
          's.id',
          's.number',
          's.status',
          's.payment_type',
          's.sale_date',
          's.due_date',
          's.grand_total',
          's.paid_total',
          's.credited_total',
          's.payment_status',
          'c.id as customer_id',
          'c.name as customer_name',
          'st.id as store_id',
          'st.name as store_name',
        ])
        .select(
          sql<string>`(SELECT coalesce(sum(round(l.qty * l.unit_price * (100 - l.discount_pct) / 100, 2)), 0)
                        FROM sale_line l WHERE l.tenant_id = s.tenant_id AND l.sale_id = s.id)`.as(
            'draft_total',
          ),
        )
        .orderBy('s.sale_date', 'desc')
        .orderBy('s.created_at', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        sales: rows.map((r) => {
          const draft = r.status === 'draft';
          const total = draft ? dec(r.draft_total) : dec(r.grand_total);
          return {
            id: r.id,
            number: r.number,
            status: r.status,
            paymentType: r.payment_type,
            saleDate: r.sale_date,
            dueDate: r.due_date,
            customer: { id: r.customer_id, name: r.customer_name },
            store: { id: r.store_id, name: r.store_name },
            grandTotal: money(total),
            paidTotal: r.paid_total,
            outstanding: draft ? '0.00' : money(total.minus(r.paid_total).minus(r.credited_total)),
            paymentStatus: r.payment_status,
          };
        }),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/sales/:id',
    auth: 'user',
    permission: 'sales.view',
    params: idParams,
    idOf: 'sale',
    async handler({ trx, tenant, params, user }) {
      const s = await getSale(trx, tenant.id, params.id, user);
      if (!s) throw notFound();
      return { sale: s };
    },
  }),

  // Prices for the sales form (D-118): what a line gets when price / discount are left empty.
  route({
    method: 'GET',
    url: '/api/customers/:id/prices',
    auth: 'user',
    permission: 'sales.create',
    params: idParams,
    query: priceQuery,
    idOf: 'customer',
    async handler({ trx, tenant, params, query }) {
      const c = await trx
        .selectFrom('customer')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .executeTakeFirst();
      if (!c) throw notFound();
      const prices = await resolvePrices(trx, tenant.id, params.id, query.itemIds);
      return { prices: [...prices.entries()].map(([itemId, p]) => ({ itemId, ...p })) };
    },
  }),

  route({
    method: 'POST',
    url: '/api/sales',
    auth: 'user',
    permission: 'sales.create',
    body: createSaleBody,
    async handler(ctx) {
      const { trx, tenant, body, user } = ctx;
      await checkRefs(trx, tenant.id, body);
      const s = await trx
        .insertInto('sale')
        .values({
          tenant_id: tenant.id,
          customer_id: body.customerId,
          store_id: body.storeId,
          sale_date: body.saleDate,
          payment_type: body.paymentType,
          due_date: await dueDateFor(
            trx,
            tenant.id,
            body.paymentType,
            body.saleDate,
            body.customerId,
            body.dueDate,
          ),
          note: body.note ?? null,
          created_by: user!.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeLines(trx, tenant.id, s.id, body.customerId, body.lines, user!);
      const sale = (await getSale(trx, tenant.id, s.id, user))!;
      await ctx.audit({ action: 'sale.create', entityType: 'sale', entityId: s.id, after: sale });
      ctx.reply.code(201);
      return { sale };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/sales/:id',
    auth: 'user',
    permission: 'sales.create',
    params: idParams,
    body: updateSaleBody,
    idOf: 'sale',
    async handler(ctx) {
      const { trx, tenant, body, params, user } = ctx;
      await lockDraft(trx, 'sale', tenant.id, params.id);
      const before = (await getSale(trx, tenant.id, params.id, user))!;
      const customerId = body.customerId ?? before.customer.id;
      const customerChanged = customerId !== before.customer.id;
      // A new customer means new prices: kept lines are priced again (price and discount left empty).
      const lines: LineInput[] =
        body.lines ??
        before.lines.map((l) => ({
          itemId: l.item.id,
          qty: l.qty,
          unitPrice: customerChanged ? undefined : l.unitPrice,
          discountPct: customerChanged ? undefined : l.discountPct,
          taxRateId: l.taxRate?.id ?? null,
        }));
      await checkRefs(trx, tenant.id, { ...body, lines });
      const paymentType = body.paymentType ?? before.paymentType;
      const saleDate = body.saleDate ?? before.saleDate;
      const dueGiven = body.dueDate !== undefined ? body.dueDate : before.dueDate;
      await trx
        .updateTable('sale')
        .set({
          customer_id: customerId,
          store_id: body.storeId ?? before.store.id,
          sale_date: saleDate,
          payment_type: paymentType,
          due_date: await dueDateFor(trx, tenant.id, paymentType, saleDate, customerId, dueGiven),
          ...(body.note !== undefined ? { note: body.note } : {}),
        })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      if (body.lines || customerChanged)
        await writeLines(trx, tenant.id, params.id, customerId, lines, user!);
      const sale = (await getSale(trx, tenant.id, params.id, user))!;
      await ctx.audit({
        action: 'sale.update',
        entityType: 'sale',
        entityId: params.id,
        before,
        after: sale,
      });
      return { sale };
    },
  }),

  route({
    method: 'POST',
    url: '/api/sales/:id/post',
    auth: 'user',
    permission: 'sales.create',
    params: idParams,
    body: postSaleBody,
    idOf: 'sale',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body, user } = ctx;
      const s = await getSale(trx, tenant.id, params.id, user);
      if (!s) throw notFound();
      // A cash sale is paid by definition; a part payment on a credit sale is a payment the user records.
      if (s.paymentType === 'credit' && body.payment && !user!.permissions.has('payments.record'))
        throw badRequest('You may sell on credit but not record a payment', { field: 'payment' });
      const posted = await postSale(engineCtx(ctx), params.id, {
        payment: body.payment ? { ...body.payment } : undefined,
        confirmOverLimit: body.confirmOverLimit,
        canOverrideLimit: user!.permissions.has('sales.override_credit_limit'),
      });
      return { sale: (await getSale(trx, tenant.id, params.id, user))!, creditCheck: posted.creditCheck };
    },
  }),

  route({
    method: 'POST',
    url: '/api/sales/:id/discard',
    auth: 'user',
    permission: 'sales.cancel', // D-113: posted sales are never cancelled, so sales.cancel discards drafts
    params: idParams,
    idOf: 'sale',
    async handler(ctx) {
      const { trx, tenant, params, user } = ctx;
      await lockDraft(trx, 'sale', tenant.id, params.id);
      await trx
        .updateTable('sale')
        .set({ status: 'cancelled' })
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', params.id)
        .execute();
      await ctx.audit({
        action: 'sale.discard',
        entityType: 'sale',
        entityId: params.id,
        before: { status: 'draft' },
        after: { status: 'cancelled' },
      });
      return { sale: (await getSale(trx, tenant.id, params.id, user))! };
    },
  }),
];
