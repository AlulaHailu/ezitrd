// Receivables / payables (D-108, D-117). Read-only. Only POSTED documents and POSTED payments count.
//   customer balance = Σ sale.grand_total − Σ sales_return.credit_total − Σ payment(in).amount
//   vendor balance   = Σ purchase.vendor_payable_total − Σ purchase_return.credit_total − Σ payment(out).amount
// Aging splits the same balance: each open document's outstanding goes to a bucket by days past its due date
// (sale: due_date, or sale_date for cash; purchase: due_date, or purchase_date), and money not tied to a
// document (unallocated payments + return credit not applied) is shown as "unapplied" (negative).
import { sql } from '@ezitrd/db';
import { D, dec, money, type Dec } from '@ezitrd/shared';
import type { EngineCtx } from './ledger';

export type PartyKind = 'customer' | 'vendor';
export type AgingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';

export function agingBucket(daysOverdue: number): AgingBucket {
  if (daysOverdue <= 0) return 'current';
  if (daysOverdue <= 30) return 'd1_30';
  if (daysOverdue <= 60) return 'd31_60';
  if (daysOverdue <= 90) return 'd61_90';
  return 'd90_plus';
}

const q = (kind: PartyKind) =>
  kind === 'customer'
    ? { doc: 'sale', ret: 'sales_return', party: 'customer_id', total: 'grand_total', date: 'sale_date', dir: 'in' }
    : { doc: 'purchase', ret: 'purchase_return', party: 'vendor_id', total: 'vendor_payable_total', date: 'purchase_date', dir: 'out' };

/** Balance of one party (positive = they owe us / we owe the vendor). Optionally only items dated before `before`. */
export async function partyBalance(ctx: EngineCtx, kind: PartyKind, partyId: string, before?: string): Promise<string> {
  const k = q(kind);
  const cut = (col: string) => (before ? sql`AND ${sql.ref(col)} < ${before}::date` : sql``);
  const { rows } = await sql<{ b: string }>`
    SELECT (
      (SELECT coalesce(sum(${sql.ref(k.total)}), 0) FROM ${sql.table(k.doc)}
        WHERE tenant_id = ${ctx.tenantId} AND ${sql.ref(k.party)} = ${partyId} AND status = 'posted' ${cut(k.date)})
    - (SELECT coalesce(sum(credit_total), 0) FROM ${sql.table(k.ret)}
        WHERE tenant_id = ${ctx.tenantId} AND ${sql.ref(k.party)} = ${partyId} AND status = 'posted' ${cut('return_date')})
    - (SELECT coalesce(sum(amount), 0) FROM payment
        WHERE tenant_id = ${ctx.tenantId} AND ${sql.ref(k.party)} = ${partyId} AND direction = ${k.dir} AND status = 'posted' ${cut('payment_date')})
    )::text AS b`.execute(ctx.trx);
  return money(rows[0]!.b);
}

export interface AgingRow {
  partyId: string;
  name: string;
  current: string;
  d1_30: string;
  d31_60: string;
  d61_90: string;
  d90_plus: string;
  unapplied: string; // <= 0
  total: string;
  overdue: string; // d1_30 + ... + d90_plus
}

/** Aging as of `asOf` (YYYY-MM-DD, normally tenant today). Parties with a zero total and nothing open are left out. */
export async function aging(ctx: EngineCtx, kind: PartyKind, asOf: string, partyId?: string): Promise<AgingRow[]> {
  const k = q(kind);
  const onlyParty = (col: string) => (partyId ? sql`AND ${sql.ref(col)} = ${partyId}` : sql``);
  const { rows: open } = await sql<{ party_id: string; days: number; outstanding: string }>`
    SELECT ${sql.ref(k.party)} AS party_id,
           (${asOf}::date - coalesce(due_date, ${sql.ref(k.date)}))::int AS days,
           (${sql.ref(k.total)} - paid_total - credited_total)::text AS outstanding
    FROM ${sql.table(k.doc)}
    WHERE tenant_id = ${ctx.tenantId} AND status = 'posted' AND ${sql.ref(k.total)} - paid_total - credited_total > 0
      ${onlyParty(k.party)}`.execute(ctx.trx);
  const { rows: unapplied } = await sql<{ party_id: string; amount: string }>`
    SELECT party_id, sum(amount)::text AS amount FROM (
      SELECT p.${sql.ref(k.party)} AS party_id,
             p.amount - coalesce((SELECT sum(pa.amount) FROM payment_allocation pa
                                  WHERE pa.tenant_id = p.tenant_id AND pa.payment_id = p.id), 0) AS amount
      FROM payment p
      WHERE p.tenant_id = ${ctx.tenantId} AND p.direction = ${k.dir} AND p.status = 'posted' ${onlyParty('p.' + k.party)}
      UNION ALL
      SELECT ${sql.ref(k.party)}, credit_total - applied_total FROM ${sql.table(k.ret)}
      WHERE tenant_id = ${ctx.tenantId} AND status = 'posted' ${onlyParty(k.party)}
    ) u WHERE amount <> 0 GROUP BY party_id`.execute(ctx.trx);

  const acc = new Map<string, Record<AgingBucket | 'unapplied', Dec>>();
  const row = (id: string) => {
    let r = acc.get(id);
    if (!r) {
      r = { current: new D(0), d1_30: new D(0), d31_60: new D(0), d61_90: new D(0), d90_plus: new D(0), unapplied: new D(0) };
      acc.set(id, r);
    }
    return r;
  };
  for (const o of open) {
    const r = row(o.party_id);
    const b = agingBucket(o.days);
    r[b] = r[b].plus(o.outstanding);
  }
  for (const u of unapplied) {
    const r = row(u.party_id);
    r.unapplied = r.unapplied.minus(u.amount);
  }
  if (acc.size === 0) return [];
  const names = await sql<{ id: string; name: string }>`
    SELECT id, name FROM ${sql.table(kind)} WHERE tenant_id = ${ctx.tenantId} AND id = ANY(${[...acc.keys()]}::uuid[])`.execute(ctx.trx);
  const nameOf = new Map(names.rows.map((n) => [n.id, n.name]));
  return [...acc.entries()]
    .map(([id, r]) => {
      const overdue = r.d1_30.plus(r.d31_60).plus(r.d61_90).plus(r.d90_plus);
      return {
        partyId: id,
        name: nameOf.get(id) ?? '',
        current: money(r.current),
        d1_30: money(r.d1_30),
        d31_60: money(r.d31_60),
        d61_90: money(r.d61_90),
        d90_plus: money(r.d90_plus),
        unapplied: money(r.unapplied),
        total: money(overdue.plus(r.current).plus(r.unapplied)),
        overdue: money(overdue),
      };
    })
    .sort((a, b) => dec(b.total).comparedTo(dec(a.total)) || a.name.localeCompare(b.name));
}

export interface StatementLine {
  date: string;
  type: 'sale' | 'sales_return' | 'purchase' | 'purchase_return' | 'payment';
  id: string;
  number: string;
  amount: string; // + raises the balance, − lowers it
  balance: string;
}

/** Statement of account for one party between two dates (inclusive): opening, lines with running balance, closing. */
export async function statement(
  ctx: EngineCtx,
  kind: PartyKind,
  partyId: string,
  from: string,
  to: string,
): Promise<{ opening: string; lines: StatementLine[]; closing: string }> {
  const k = q(kind);
  const opening = await partyBalance(ctx, kind, partyId, from);
  const { rows } = await sql<{ date: string; type: StatementLine['type']; id: string; number: string; amount: string; ts: Date }>`
    SELECT * FROM (
      SELECT ${sql.ref(k.date)}::text AS date, ${k.doc}::text AS type, id, number, ${sql.ref(k.total)}::text AS amount,
             coalesce(posted_at, created_at) AS ts
      FROM ${sql.table(k.doc)} WHERE tenant_id = ${ctx.tenantId} AND ${sql.ref(k.party)} = ${partyId} AND status = 'posted'
        AND ${sql.ref(k.date)} BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT return_date::text, ${k.ret}::text, id, number, (-credit_total)::text, created_at
      FROM ${sql.table(k.ret)} WHERE tenant_id = ${ctx.tenantId} AND ${sql.ref(k.party)} = ${partyId} AND status = 'posted'
        AND return_date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT payment_date::text, 'payment', id, number, (-amount)::text, created_at
      FROM payment WHERE tenant_id = ${ctx.tenantId} AND ${sql.ref(k.party)} = ${partyId} AND direction = ${k.dir}
        AND status = 'posted' AND payment_date BETWEEN ${from}::date AND ${to}::date
    ) s ORDER BY date, ts, id`.execute(ctx.trx);
  let bal = dec(opening);
  const lines = rows.map((r) => {
    bal = bal.plus(r.amount);
    return { date: r.date, type: r.type, id: r.id, number: r.number, amount: money(r.amount), balance: money(bal) };
  });
  return { opening, lines, closing: money(bal) };
}
