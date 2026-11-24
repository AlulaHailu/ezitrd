// Withholding receipts and the tax summary (D-114a, D-123, D-124). The arithmetic and the rules live in
// packages/stock-engine (recordWithholding, withholdingSummary, vatSummary); this file only checks ids, permissions
// and shapes the answers.
//
// What the sale / purchase views get (withholdingInfo), only while tax is on:
//   receipt    the live withholding receipt of the document, if any
//   canRecord  the document may get a receipt now (posted, still owes, no live receipt; purchases only when we are
//              a withholding agent)
//   suggested  the screen should point it out: amount before VAT above the tenant's goods threshold, and the
//              customer withholds (sale) / we are a withholding agent (purchase). NULL threshold = never.
//   rates      active withholding rates with base x rate (half-up, 2 dp) for each, so the browser does no money math
import { sql, type TenantTx } from '@ezitrd/db';
import { recordWithholding, vatSummary, withholdingSummary } from '@ezitrd/stock-engine';
import { D, dec, money, recordWithholdingBody, taxReportQuery } from '@ezitrd/shared';
import { route, type RouteDef } from '../http/route';
import { assertRefs, engineCtx } from '../services/documents';
import { getPayment } from './payments';
import { taxEnabled } from './items';

export interface WithholdingInfo {
  receipt: {
    id: string;
    number: string;
    receiptNo: string;
    date: string;
    amount: string;
    ratePct: string;
  } | null;
  base: string;
  canRecord: boolean;
  suggested: boolean;
  rates: { id: string; name: string; ratePct: string; amount: string }[];
}

/** Withholding details of a sale or purchase for its view; null when tax is off or the document is not posted. */
export async function withholdingInfo(
  trx: TenantTx,
  tenantId: string,
  doc: 'sale' | 'purchase',
  id: string,
): Promise<WithholdingInfo | null> {
  if (!(await taxEnabled(trx, tenantId))) return null;
  const { rows } =
    doc === 'sale'
      ? await sql<{ status: string; base: string; owed: string; flag: boolean; party: string | null }>`
          SELECT s.status, (s.grand_total - s.tax_total)::text AS base,
                 (s.grand_total - s.paid_total - s.credited_total)::text AS owed,
                 coalesce(c.withholds_tax, false) AS flag, s.customer_id AS party
          FROM sale s LEFT JOIN customer c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
          WHERE s.tenant_id = ${tenantId} AND s.id = ${id}`.execute(trx)
      : await sql<{ status: string; base: string; owed: string; flag: boolean; party: string | null }>`
          SELECT p.status, (p.vendor_payable_total - p.tax_total)::text AS base,
                 (p.vendor_payable_total - p.paid_total - p.credited_total)::text AS owed,
                 t.withholding_agent AS flag, p.vendor_id AS party
          FROM purchase p JOIN tenant t ON t.id = p.tenant_id
          WHERE p.tenant_id = ${tenantId} AND p.id = ${id}`.execute(trx);
  const d = rows[0];
  if (!d || d.status !== 'posted') return null;

  const col = doc === 'sale' ? sql.ref('a.sale_id') : sql.ref('a.purchase_id');
  const live = await sql<{
    id: string;
    number: string;
    reference: string;
    date: string;
    amount: string;
    rate: string;
  }>`
    SELECT p.id, p.number, p.reference, p.payment_date::text AS date, p.amount::text AS amount,
           p.withholding_rate_pct::text AS rate
    FROM payment_allocation a JOIN payment p ON p.tenant_id = a.tenant_id AND p.id = a.payment_id
    WHERE a.tenant_id = ${tenantId} AND ${col} = ${id} AND p.method = 'withholding' AND p.status = 'posted'
    LIMIT 1`.execute(trx);
  const receipt = live.rows[0]
    ? {
        id: live.rows[0].id,
        number: live.rows[0].number,
        receiptNo: live.rows[0].reference,
        date: live.rows[0].date,
        amount: live.rows[0].amount,
        ratePct: live.rows[0].rate,
      }
    : null;

  const t = await trx
    .selectFrom('tenant')
    .select('withholding_goods_threshold')
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  const rates = await trx
    .selectFrom('tax_rate')
    .select(['id', 'name', 'rate_pct'])
    .where('tenant_id', '=', tenantId)
    .where('kind', '=', 'withholding')
    .where('is_active', '=', true)
    .orderBy('rate_pct')
    .orderBy('name')
    .execute();
  const base = dec(d.base);
  const open = !receipt && dec(d.owed).greaterThan(0) && d.party !== null;
  const canRecord = open && (doc === 'sale' || d.flag);
  const threshold = t.withholding_goods_threshold;
  return {
    receipt,
    base: money(base),
    canRecord,
    suggested: canRecord && d.flag && threshold !== null && base.greaterThan(threshold),
    rates: rates.map((r) => ({
      id: r.id,
      name: r.name,
      ratePct: r.rate_pct,
      amount: money(base.times(r.rate_pct).dividedBy(100).toDecimalPlaces(2, D.ROUND_HALF_UP)),
    })),
  };
}

export const withholdingRoutes: RouteDef[] = [
  route({
    method: 'POST',
    url: '/api/withholdings',
    auth: 'user',
    permission: 'payments.record',
    body: recordWithholdingBody,
    stock: true,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      // Other tenants' (and unknown) documents and rates get the same 400 (docs/05 §8.3).
      await assertRefs(trx, tenant.id, body.direction === 'in' ? 'sale' : 'purchase', [body.docId]);
      await assertRefs(trx, tenant.id, 'tax_rate', [body.taxRateId]);
      const r = await recordWithholding(engineCtx(ctx), {
        direction: body.direction,
        docId: body.docId,
        date: body.date,
        taxRateId: body.taxRateId,
        receiptNo: body.receiptNo,
        amount: body.amount,
        note: body.note ?? null,
      });
      ctx.reply.code(201);
      return { payment: (await getPayment(trx, tenant.id, r.id))! };
    },
  }),

  route({
    method: 'GET',
    url: '/api/reports/tax',
    auth: 'user',
    permission: 'reports.view',
    query: taxReportQuery,
    async handler(ctx) {
      const { trx, tenant, query } = ctx;
      const period = { from: query.from, to: query.to };
      const e = engineCtx(ctx);
      return {
        taxEnabled: await taxEnabled(trx, tenant.id),
        from: query.from,
        to: query.to,
        vat: await vatSummary(e, period),
        withholding: await withholdingSummary(e, period),
      };
    },
  }),
];
