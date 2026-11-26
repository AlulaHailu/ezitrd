// Phase 5 reports (D-139). Read-only queries over POSTED documents (docs/03 §6: no pre-built tables; materialise
// later only if measured slow). Quantities are in the item's base unit. Revenue = line totals after discount,
// without tax. A posted sales return in the period takes its quantity and revenue off; its cost comes back only
// when the goods went back on the shelf (restock), because damaged goods are a cost that stays.
//
//   Fast movers: net quantity sold in the period, per day, and days of cover (stock on hand / sales per day).
//   ABC:         items ranked by net revenue; an item is A while the share of the items BEFORE it is under 80 %,
//                B while under 95 %, else C (so the item that crosses 80 % is still A).
//   Slow / dead: items with stock on hand and no sale for slowDays / deadDays, counted from the LATER of the last
//                sale and the oldest stock still on hand (stock that just arrived is not slow).
import { sql, type TenantTx } from '@ezitrd/db';
import { D, dec, money, qty, type Dec } from '@ezitrd/shared';

export interface ItemRef {
  id: string;
  sku: string;
  name: string;
}

/** Days between two ISO dates, both included. */
export function periodDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const storeCond = (col: string, storeId?: string) =>
  storeId ? sql`AND ${sql.ref(col)} = ${storeId}` : sql``;

interface NetRow {
  item_id: string;
  sku: string;
  name: string;
  qty_sold: string;
  qty_returned: string;
  revenue: string;
  cost: string;
  on_hand: string;
}

/** Sold minus returned per item in [from, to] (posted documents only). */
async function netSales(trx: TenantTx, tenantId: string, from: string, to: string, storeId?: string) {
  const { rows } = await sql<NetRow>`
    WITH sold AS (
      SELECT l.item_id, sum(l.qty) AS qty, sum(l.line_total) AS revenue, sum(l.cogs) AS cost
      FROM sale_line l JOIN sale s ON s.tenant_id = l.tenant_id AND s.id = l.sale_id
      WHERE l.tenant_id = ${tenantId} AND s.status = 'posted'
        AND s.sale_date BETWEEN ${from}::date AND ${to}::date ${storeCond('s.store_id', storeId)}
      GROUP BY l.item_id
    ), ret AS (
      SELECT rl.item_id, sum(rl.qty) AS qty, sum(rl.line_total) AS revenue,
             sum(CASE WHEN rl.restock THEN (
               SELECT coalesce(sum(b.qty * b.unit_cost), 0) FROM sales_return_line_batch b
               WHERE b.tenant_id = rl.tenant_id AND b.return_line_id = rl.id) ELSE 0 END) AS cost
      FROM sales_return_line rl JOIN sales_return r ON r.tenant_id = rl.tenant_id AND r.id = rl.return_id
      WHERE rl.tenant_id = ${tenantId} AND r.status = 'posted'
        AND r.return_date BETWEEN ${from}::date AND ${to}::date ${storeCond('r.store_id', storeId)}
      GROUP BY rl.item_id
    ), oh AS (
      SELECT item_id, sum(qty_on_hand) AS qty FROM stock_balance
      WHERE tenant_id = ${tenantId} ${storeCond('store_id', storeId)} GROUP BY item_id
    )
    SELECT i.id AS item_id, i.sku, i.name,
           coalesce(sold.qty, 0)::text AS qty_sold, coalesce(ret.qty, 0)::text AS qty_returned,
           (coalesce(sold.revenue, 0) - coalesce(ret.revenue, 0))::text AS revenue,
           (coalesce(sold.cost, 0) - coalesce(ret.cost, 0))::text AS cost,
           coalesce(oh.qty, 0)::text AS on_hand
    FROM sold FULL JOIN ret USING (item_id)
    JOIN item i ON i.tenant_id = ${tenantId} AND i.id = coalesce(sold.item_id, ret.item_id)
    LEFT JOIN oh ON oh.item_id = i.id`.execute(trx);
  return rows;
}

const ref = (r: { item_id: string; sku: string; name: string }): ItemRef => ({
  id: r.item_id,
  sku: r.sku,
  name: r.name,
});
const byName = (a: { name: string; item_id: string }, b: { name: string; item_id: string }) =>
  a.name.localeCompare(b.name) || a.item_id.localeCompare(b.item_id);

export async function fastMovers(
  trx: TenantTx,
  tenantId: string,
  o: { from: string; to: string; storeId?: string; limit: number; withCost: boolean },
) {
  const days = periodDays(o.from, o.to);
  const rows = (await netSales(trx, tenantId, o.from, o.to, o.storeId))
    .map((r) => ({ ...r, net: dec(r.qty_sold).minus(r.qty_returned) }))
    .filter((r) => r.net.greaterThan(0))
    .sort((a, b) => b.net.comparedTo(a.net) || byName(a, b))
    .slice(0, o.limit);
  return {
    from: o.from,
    to: o.to,
    days,
    rows: rows.map((r) => ({
      item: ref(r),
      qtySold: qty(r.qty_sold),
      qtyReturned: qty(r.qty_returned),
      netQty: qty(r.net),
      revenue: money(r.revenue),
      ...(o.withCost ? { cost: money(r.cost), margin: money(dec(r.revenue).minus(money(r.cost))) } : {}),
      perDay: qty(r.net.div(days)),
      onHand: qty(r.on_hand),
      /** Days the stock on hand lasts at this pace (whole days, half up). */
      daysOfCover: dec(r.on_hand).times(days).div(r.net).toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber(),
    })),
  };
}

export const ABC_A_PCT = 80;
export const ABC_B_PCT = 95;

export async function abcAnalysis(
  trx: TenantTx,
  tenantId: string,
  o: { from: string; to: string; storeId?: string },
) {
  const rows = (await netSales(trx, tenantId, o.from, o.to, o.storeId))
    .map((r) => ({ ...r, rev: dec(r.revenue) }))
    .filter((r) => r.rev.greaterThan(0))
    .sort((a, b) => b.rev.comparedTo(a.rev) || byName(a, b));
  const total = rows.reduce((s: Dec, r) => s.plus(r.rev), new D(0));
  const pct = (v: Dec) => (total.isZero() ? new D(0) : v.times(100).div(total));
  let before = new D(0);
  const counts = { A: 0, B: 0, C: 0 };
  const out = rows.map((r) => {
    const shareBefore = pct(before);
    const cls = shareBefore.lessThan(ABC_A_PCT) ? 'A' : shareBefore.lessThan(ABC_B_PCT) ? 'B' : 'C';
    counts[cls] += 1;
    before = before.plus(r.rev);
    return {
      item: ref(r),
      netQty: qty(dec(r.qty_sold).minus(r.qty_returned)),
      revenue: money(r.rev),
      share: money(pct(r.rev)),
      cumulative: money(pct(before)),
      class: cls,
    };
  });
  return {
    from: o.from,
    to: o.to,
    total: money(total),
    thresholds: { A: ABC_A_PCT, B: ABC_B_PCT },
    counts,
    rows: out,
  };
}

export async function slowStock(
  trx: TenantTx,
  tenantId: string,
  o: { today: string; storeId?: string; slowDays: number; deadDays: number; withCost: boolean },
) {
  const { rows } = await sql<{
    item_id: string;
    sku: string;
    name: string;
    on_hand: string;
    value: string;
    oldest: string;
    last_sale: string | null;
    idle: number;
  }>`
    WITH oh AS (
      SELECT sb.item_id, sum(sb.qty_on_hand) AS qty, sum(sb.qty_on_hand * b.unit_cost) AS value,
             min(b.received_date) AS oldest
      FROM stock_balance sb JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
      WHERE sb.tenant_id = ${tenantId} AND sb.qty_on_hand > 0 ${storeCond('sb.store_id', o.storeId)}
      GROUP BY sb.item_id
    ), last AS (
      SELECT l.item_id, max(s.sale_date) AS d
      FROM sale_line l JOIN sale s ON s.tenant_id = l.tenant_id AND s.id = l.sale_id
      WHERE l.tenant_id = ${tenantId} AND s.status = 'posted' ${storeCond('s.store_id', o.storeId)}
      GROUP BY l.item_id
    ), x AS (
      SELECT i.id AS item_id, i.sku, i.name, oh.qty, oh.value, oh.oldest, last.d,
             (${o.today}::date - greatest(oh.oldest, last.d)) AS idle
      FROM oh JOIN item i ON i.tenant_id = ${tenantId} AND i.id = oh.item_id
      LEFT JOIN last ON last.item_id = oh.item_id
    )
    SELECT item_id, sku, name, qty::text AS on_hand, value::text AS value, oldest::text AS oldest,
           d::text AS last_sale, idle
    FROM x WHERE idle >= ${o.slowDays}
    ORDER BY idle DESC, name, item_id`.execute(trx);
  let slowValue = new D(0);
  let deadValue = new D(0);
  const out = rows.map((r) => {
    const status = r.idle >= o.deadDays ? 'dead' : 'slow';
    const value = dec(money(r.value));
    if (status === 'dead') deadValue = deadValue.plus(value);
    else slowValue = slowValue.plus(value);
    return {
      item: ref(r),
      status,
      lastSaleDate: r.last_sale,
      oldestStockDate: r.oldest,
      daysIdle: r.idle,
      onHand: qty(r.on_hand),
      ...(o.withCost ? { value: money(value) } : {}),
    };
  });
  return {
    asOf: o.today,
    slowDays: o.slowDays,
    deadDays: o.deadDays,
    counts: {
      slow: out.filter((r) => r.status === 'slow').length,
      dead: out.filter((r) => r.status === 'dead').length,
    },
    ...(o.withCost ? { totals: { slowValue: money(slowValue), deadValue: money(deadValue) } } : {}),
    rows: out,
  };
}

/** Stock value at FIFO batch cost (needs reports.cost_margin to be shown). */
export async function stockValue(trx: TenantTx, tenantId: string): Promise<string> {
  const { rows } = await sql<{ v: string }>`
    SELECT coalesce(sum(sb.qty_on_hand * b.unit_cost), 0)::text AS v
    FROM stock_balance sb JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
    WHERE sb.tenant_id = ${tenantId} AND sb.qty_on_hand > 0`.execute(trx);
  return money(rows[0]!.v);
}
