// Payments (Phase 4, D-115, D-116): money in from customers, money out to vendors. Allocations tie a payment to
// posted documents of the same party; the rest stays on account and can be allocated later. Payments are never
// edited or deleted, only voided with a reason. All money writes go through packages/stock-engine.
import { sql, type TenantTx } from '@ezitrd/db';
import { allocatePayment, recordPayment, voidPayment } from '@ezitrd/stock-engine';
import {
  allocatePaymentBody,
  dec,
  money,
  paymentListQuery,
  recordPaymentBody,
  uuid,
  voidPaymentBody,
} from '@ezitrd/shared';
import { z } from 'zod';
import { notFound } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { assertRefs, engineCtx } from '../services/documents';
import { likePattern } from '../services/list';

const idParams = z.object({ id: uuid });

export async function getPayment(trx: TenantTx, tenantId: string, id: string) {
  const p = await trx
    .selectFrom('payment as p')
    .leftJoin('customer as c', (j) =>
      j.onRef('c.tenant_id', '=', 'p.tenant_id').onRef('c.id', '=', 'p.customer_id'),
    )
    .leftJoin('vendor as v', (j) =>
      j.onRef('v.tenant_id', '=', 'p.tenant_id').onRef('v.id', '=', 'p.vendor_id'),
    )
    .leftJoin('app_user as u', (j) =>
      j.onRef('u.tenant_id', '=', 'p.tenant_id').onRef('u.id', '=', 'p.voided_by'),
    )
    .selectAll('p')
    .select(['c.name as customer_name', 'v.name as vendor_name', 'u.full_name as voided_by_name'])
    .where('p.tenant_id', '=', tenantId)
    .where('p.id', '=', id)
    .executeTakeFirst();
  if (!p) return null;
  const allocs = await trx
    .selectFrom('payment_allocation as a')
    .leftJoin('sale as s', (j) => j.onRef('s.tenant_id', '=', 'a.tenant_id').onRef('s.id', '=', 'a.sale_id'))
    .leftJoin('purchase as pu', (j) =>
      j.onRef('pu.tenant_id', '=', 'a.tenant_id').onRef('pu.id', '=', 'a.purchase_id'),
    )
    .select([
      'a.id',
      'a.amount',
      'a.sale_id',
      'a.purchase_id',
      's.number as sale_number',
      's.sale_date',
      'pu.number as purchase_number',
      'pu.purchase_date',
    ])
    .where('a.tenant_id', '=', tenantId)
    .where('a.payment_id', '=', id)
    .orderBy('a.id')
    .execute();
  const allocated = allocs.reduce((s, a) => s.plus(a.amount), dec('0'));
  const isIn = p.direction === 'in';
  return {
    id: p.id,
    number: p.number,
    direction: p.direction,
    status: p.status,
    party: isIn
      ? { kind: 'customer', id: p.customer_id!, name: p.customer_name ?? '' }
      : { kind: 'vendor', id: p.vendor_id!, name: p.vendor_name ?? '' },
    date: p.payment_date,
    amount: p.amount,
    method: p.method,
    reference: p.reference,
    note: p.note,
    /** Withholding receipts only (D-123): the amount before VAT and the rate it was worked out with. */
    withholding:
      p.method === 'withholding' ? { base: p.withholding_base!, ratePct: p.withholding_rate_pct! } : null,
    allocated: money(allocated),
    // A void payment has nothing on account: its allocations stay as history only (D-116).
    unallocated: p.status === 'posted' ? money(dec(p.amount).minus(allocated)) : '0.00',
    voided: p.voided_at ? { at: p.voided_at, by: p.voided_by_name ?? '', reason: p.void_reason ?? '' } : null,
    createdAt: p.created_at,
    allocations: allocs.map((a) => ({
      id: a.id,
      amount: a.amount,
      doc: a.sale_id
        ? { type: 'sale', id: a.sale_id, number: a.sale_number, date: a.sale_date }
        : { type: 'purchase', id: a.purchase_id!, number: a.purchase_number, date: a.purchase_date },
    })),
  };
}

export const paymentRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/payments',
    auth: 'user',
    permission: 'payments.view',
    query: paymentListQuery,
    async handler({ trx, tenant, query }) {
      let q = trx
        .selectFrom('payment as p')
        .leftJoin('customer as c', (j) =>
          j.onRef('c.tenant_id', '=', 'p.tenant_id').onRef('c.id', '=', 'p.customer_id'),
        )
        .leftJoin('vendor as v', (j) =>
          j.onRef('v.tenant_id', '=', 'p.tenant_id').onRef('v.id', '=', 'p.vendor_id'),
        )
        .where('p.tenant_id', '=', tenant.id);
      if (query.status) q = q.where('p.status', '=', query.status);
      if (query.direction) q = q.where('p.direction', '=', query.direction);
      if (query.q) {
        const pat = likePattern(query.q);
        q = q.where((eb) =>
          eb.or([
            eb(sql`lower(p.number)`, 'like', pat),
            eb(sql`lower(coalesce(p.reference, ''))`, 'like', pat),
            eb(sql`lower(coalesce(c.name, v.name, ''))`, 'like', pat),
          ]),
        );
      }
      const rows = await q
        .select([
          'p.id',
          'p.number',
          'p.direction',
          'p.status',
          'p.payment_date',
          'p.amount',
          'p.method',
          'p.reference',
          'p.customer_id',
          'p.vendor_id',
          'c.name as customer_name',
          'v.name as vendor_name',
        ])
        .select(
          sql<string>`(SELECT coalesce(sum(a.amount), 0)::text FROM payment_allocation a
                        WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id)`.as('allocated'),
        )
        .orderBy('p.payment_date', 'desc')
        .orderBy('p.created_at', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      return {
        payments: rows.map((r) => ({
          id: r.id,
          number: r.number,
          direction: r.direction,
          status: r.status,
          date: r.payment_date,
          amount: r.amount,
          method: r.method,
          reference: r.reference,
          party:
            r.direction === 'in'
              ? { kind: 'customer', id: r.customer_id!, name: r.customer_name ?? '' }
              : { kind: 'vendor', id: r.vendor_id!, name: r.vendor_name ?? '' },
          unallocated: r.status === 'posted' ? money(dec(r.amount).minus(r.allocated)) : '0.00',
        })),
      };
    },
  }),

  route({
    method: 'GET',
    url: '/api/payments/:id',
    auth: 'user',
    permission: 'payments.view',
    params: idParams,
    idOf: 'payment',
    async handler({ trx, tenant, params }) {
      const p = await getPayment(trx, tenant.id, params.id);
      if (!p) throw notFound();
      return { payment: p };
    },
  }),

  route({
    method: 'POST',
    url: '/api/payments',
    auth: 'user',
    permission: 'payments.record',
    body: recordPaymentBody,
    stock: true,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const inbound = body.direction === 'in';
      // Ids from the body: other tenants' (and unknown) parties and documents get the same 400 (docs/05 §8.3).
      await assertRefs(trx, tenant.id, inbound ? 'customer' : 'vendor', [body.partyId]);
      await assertRefs(
        trx,
        tenant.id,
        inbound ? 'sale' : 'purchase',
        body.allocations.map((a) => a.docId),
      );
      const r = await recordPayment(engineCtx(ctx), {
        direction: body.direction,
        partyId: body.partyId,
        date: body.date,
        amount: body.amount,
        method: body.method,
        reference: body.reference ?? null,
        note: body.note ?? null,
        allocations: body.allocations,
      });
      ctx.reply.code(201);
      return { payment: (await getPayment(trx, tenant.id, r.id))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/payments/:id/allocate',
    auth: 'user',
    permission: 'payments.record',
    params: idParams,
    body: allocatePaymentBody,
    idOf: 'payment',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const p = await getPayment(trx, tenant.id, params.id);
      if (!p) throw notFound();
      await assertRefs(
        trx,
        tenant.id,
        p.direction === 'in' ? 'sale' : 'purchase',
        body.allocations.map((a) => a.docId),
      );
      await allocatePayment(engineCtx(ctx), params.id, body.allocations);
      return { payment: (await getPayment(trx, tenant.id, params.id))! };
    },
  }),

  route({
    method: 'POST',
    url: '/api/payments/:id/void',
    auth: 'user',
    permission: 'payments.record',
    params: idParams,
    body: voidPaymentBody,
    idOf: 'payment',
    stock: true,
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      if (!(await getPayment(trx, tenant.id, params.id))) throw notFound();
      await voidPayment(engineCtx(ctx), params.id, body.reason);
      return { payment: (await getPayment(trx, tenant.id, params.id))! };
    },
  }),
];
