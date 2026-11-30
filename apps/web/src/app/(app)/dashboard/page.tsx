'use client';
// Dashboard (dashboard.view, D-51; layout D-146 after the owner's reference "Dashboard 2"). The server sends only
// the widgets this user's permissions allow, so a storekeeper sees stock and deliveries, a seller sales, cash to
// collect and stock, a manager everything. Cost, margin and stock value need reports.cost_margin; sales by seller
// needs reports.view. Sales = posted sales without tax, before returns, over the chosen period (7 / 30 days,
// 13 / 52 weeks ending today) compared with the same number of days just before.
import { D } from '@ezitrd/shared';
import { useEffect, useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { DateText, fmtDate, useCalendar } from '@/lib/dates';
import { useSession } from '@/lib/session';
import { Alerts, errorText, fmtDec, fmtMoney } from '@/lib/ui';

interface Share {
  id: string;
  name: string;
  total: string;
  count: number;
  pct: string;
}
interface Bucket {
  from: string;
  to: string;
  total: string;
  count: number;
}
interface Sales {
  days: number;
  from: string;
  to: string;
  total: string;
  count: number;
  previous: { from: string; to: string; total: string; count: number };
  changePct: string | null;
  biggestSale: { id: string; number: string; date: string; customer: string; total: string } | null;
  buckets: Bucket[];
  byStore: Share[];
  topCustomers: Share[];
  bySeller?: Share[];
}
interface Dashboard {
  cashToCollect?: {
    total: string;
    overdue: string;
    customers: number;
    overdueCustomers: number;
    top: { id: string; name: string; total: string; overdue: string }[];
  };
  payablesDue?: { days: number; total: string; overdue: string; vendors: number };
  sales?: Sales;
  grossMargin?: { revenue: string; cost: string; margin: string; pct: string | null };
  stockAlerts?: {
    outOfStock: number;
    belowMinimum: number;
    rows: {
      item: { id: string; sku: string; name: string };
      store: { id: string; name: string };
      onHand: string;
      minQty: string | null;
    }[];
  };
  fastMovers?: { rows: { item: { id: string; name: string }; netQty: string }[] };
  deliveries?: {
    count: number;
    rows: {
      id: string;
      number: string;
      vendor: string;
      expected: string | null;
      ordered: string;
      received: string;
      overdue: boolean;
    }[];
  };
  stockValue?: string;
}

const PERIODS = [
  { days: 7, label: '7 days', long: 'last 7 days', unit: 'day' },
  { days: 30, label: '30 days', long: 'last 30 days', unit: 'day' },
  { days: 91, label: '13 weeks', long: 'last 13 weeks', unit: 'week' },
  { days: 364, label: '52 weeks', long: 'last 52 weeks', unit: '4 weeks' },
] as const;

/** Whole part and decimals of a money string, so the decimals can be shown lighter ("528,976" + ".82"). */
function splitMoney(s: string): [string, string] {
  const f = fmtMoney(s);
  const i = f.lastIndexOf('.');
  return [f.slice(0, i), f.slice(i)];
}

/**
 * Bar height in % of the largest bucket. Display only: amounts are parsed to numbers here to draw bars, never to
 * calculate money (every shown figure is the server's string).
 */
function heights(buckets: Bucket[]): number[] {
  const v = buckets.map((b) => Number(b.total));
  const max = Math.max(...v, 0);
  return v.map((x) => (max === 0 ? 0 : (x / max) * 100));
}

function Change({ pct }: { pct: string | null }) {
  if (pct === null) return <span className="chg flat">no sales before</span>;
  const down = pct.startsWith('-');
  const flat = /^-?0(\.0)?$/.test(pct);
  return (
    <span className={`chg ${flat ? 'flat' : down ? 'down' : 'up'}`}>
      {flat ? '' : down ? '▼ ' : '▲ '}
      {/* A period after almost no sales gives figures like 147279.1 %: shown as "over 999 %". */}
      {!down && Number(pct) >= 1000 ? 'over 999' : down ? pct.slice(1) : pct} %
    </span>
  );
}

function Tile({
  label,
  value,
  note,
  href,
  tone,
}: {
  label: string;
  value: string;
  note?: string;
  href?: string;
  tone?: 'dark' | 'accent';
}) {
  const body = (
    <>
      <span className="t-lbl">{label}</span>
      <span className="t-val" title={value}>
        {value}
      </span>
      {note && (
        <span className="t-note" title={note}>
          {note}
        </span>
      )}
    </>
  );
  const cls = `tile${tone ? ` ${tone}` : ''}`;
  return href ? (
    <a className={cls} href={href}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function SalesChart({ s, unit }: { s: Sales; unit: string }) {
  const cal = useCalendar();
  const [hover, setHover] = useState<number | null>(null);
  const h = heights(s.buckets);
  const max = s.buckets.reduce((m, b) => (Number(b.total) > Number(m.total) ? b : m), s.buckets[0]!);
  const range = (b: Bucket) =>
    b.from === b.to ? fmtDate(b.from, cal) : `${fmtDate(b.from, cal)} – ${fmtDate(b.to, cal)}`;
  const avg =
    s.count === 0 ? null : new D(s.total).div(s.count).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
  return (
    <div className="card chart-card">
      <div className="chart-side">
        <div>
          <div className="s-lbl">Total (ETB)</div>
          <div className="s-val">{fmtMoney(s.total)}</div>
        </div>
        <div>
          <div className="s-lbl">Sales</div>
          <div className="s-val">{s.count}</div>
        </div>
        <div>
          <div className="s-lbl">Average sale (ETB)</div>
          <div className="s-val">{avg === null ? '—' : fmtMoney(avg)}</div>
        </div>
      </div>
      <div className="chart-main">
        <h2 className="h">Sales per {unit}</h2>
        {s.count === 0 ? (
          <p className="muted">No sales in this period.</p>
        ) : (
          <>
            <div
              className="bars"
              role="img"
              aria-label={`Sales per ${unit}, highest ${fmtMoney(max.total)} ETB`}
            >
              <div className="grid" style={{ top: 8 }}>
                <span>{fmtMoney(max.total)}</span>
              </div>
              {s.buckets.map((b, i) => (
                <div
                  key={b.from}
                  className={`bar-col${hover === i ? ' on' : ''}`}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                >
                  <div className={`bar${h[i] === 0 ? ' zero' : ''}`} style={{ height: `${h[i]}%` }} />
                  {hover === i && (
                    <div className="bar-tip">
                      {range(b)}
                      <br />
                      <strong>{fmtMoney(b.total)} ETB</strong> · {b.count} sale{b.count === 1 ? '' : 's'}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="bar-axis">
              <span>{fmtDate(s.buckets[0]!.from, cal)}</span>
              <span>{fmtDate(s.to, cal)}</span>
            </div>
            <details className="as-table">
              <summary>Show as table</summary>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Period</th>
                    <th className="num">Sales</th>
                    <th className="num">Total (ETB)</th>
                  </tr>
                </thead>
                <tbody>
                  {s.buckets.map((b) => (
                    <tr key={b.from}>
                      <td>{range(b)}</td>
                      <td className="num">{b.count}</td>
                      <td className="num">{fmtMoney(b.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        )}
      </div>
    </div>
  );
}

function Ranking({ title, rows, href }: { title: string; rows: Share[]; href?: (id: string) => string }) {
  return (
    <div className="card">
      <h2 className="h">{title}</h2>
      {rows.length === 0 ? (
        <p className="muted">No sales in this period.</p>
      ) : (
        <ul className="rank">
          {rows.map((r) => (
            <li key={r.id}>
              <span className="av" aria-hidden="true">
                {r.name.charAt(0).toUpperCase()}
              </span>
              <span className="nm">
                {href ? (
                  <a className="link" href={href(r.id)}>
                    {r.name}
                  </a>
                ) : (
                  r.name
                )}
                <span className="muted small">
                  {' '}
                  · {r.count} sale{r.count === 1 ? '' : 's'}
                </span>
              </span>
              <span className="amt">{fmtMoney(r.total)}</span>
              <span className="pc">{r.pct} %</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const { session, can } = useSession();
  const cal = useCalendar();
  const [days, setDays] = useState(30);
  const [d, setD] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const allowed = can('dashboard.view');

  useEffect(() => {
    if (!allowed) return;
    let live = true; // only the latest period's answer may update the screen
    api<Dashboard>(`/api/dashboard?days=${days}`)
      .then((x) => live && setD(x))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [allowed, days]);

  if (!allowed) return <NoAccess />;
  const empty = d && Object.keys(d).length === 0;
  const s = d?.sales;
  // Labels follow the figures on screen (the reply's period), not the button just pressed, so a slow reply never
  // shows 30-day figures under a 52-week label.
  const period = PERIODS.find((p) => p.days === (s?.days ?? days)) ?? PERIODS[1];
  const first = session?.user.fullName.split(' ')[0] ?? '';

  return (
    <div className="stack">
      <div className="dash-head">
        <div>
          <h1 className="dash-title">
            Dashboard · <strong>Welcome, {first}</strong>
          </h1>
        </div>
        {d?.sales && (
          <div className="seg" role="group" aria-label="Period">
            {PERIODS.map((p) => (
              <button key={p.days} aria-pressed={p.days === days} onClick={() => setDays(p.days)}>
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <Alerts error={error} notice="" />
      {!d && !error && <p className="muted">Loading…</p>}
      {empty && (
        <div className="card muted">Your role has no dashboard widgets. Use the menu on the left.</div>
      )}

      {s && (
        <div className="hero-grid">
          <div className="card hero">
            <div className="lbl">Sales, {period.long}</div>
            <div className="big">
              <span className="cur">ETB</span>
              <span>
                {splitMoney(s.total)[0]}
                <span className="dec">{splitMoney(s.total)[1]}</span>
              </span>
              <Change pct={s.changePct} />
            </div>
            <div className="muted small">
              Without tax, before returns · {s.count} sale{s.count === 1 ? '' : 's'}
            </div>
            <div className="muted small" style={{ marginTop: 4 }}>
              Previous {period.label}: {fmtMoney(s.previous.total)} ({fmtDate(s.previous.from, cal)} –{' '}
              {fmtDate(s.previous.to, cal)})
            </div>
          </div>
          <div className="tiles">
            {s.topCustomers[0] && (
              <Tile
                label="Top customer"
                value={s.topCustomers[0].name}
                note={`${fmtMoney(s.topCustomers[0].total)} ETB · ${s.topCustomers[0].pct} %`}
              />
            )}
            <Tile
              label="Biggest sale"
              tone="dark"
              value={s.biggestSale ? fmtMoney(s.biggestSale.total) : '—'}
              note={s.biggestSale ? `${s.biggestSale.number} · ${s.biggestSale.customer}` : 'No sales yet'}
              href={s.biggestSale ? `/sales/${s.biggestSale.id}` : undefined}
            />
            {d?.grossMargin && (
              <Tile
                label="Gross margin"
                tone="accent"
                value={d.grossMargin.pct === null ? '—' : `${d.grossMargin.pct} %`}
                note={`${fmtMoney(d.grossMargin.margin)} ETB on FIFO cost`}
              />
            )}
            {d?.stockValue !== undefined && (
              <Tile
                label="Stock value (ETB)"
                value={fmtMoney(d.stockValue)}
                note="At FIFO batch cost, today"
                href="/stock"
              />
            )}
          </div>
        </div>
      )}

      {s && s.byStore.length > 0 && (
        <div className="sharebar" aria-label="Sales by store">
          {s.byStore.map((st) => (
            <div key={st.id} className="share" style={{ flexGrow: Math.max(Number(st.pct), 8) }}>
              <span className="nm">{st.name}</span>
              <span className="amt">{fmtMoney(st.total)}</span>
              <span className="pc">{st.pct} %</span>
            </div>
          ))}
          {can('reports.view') && (
            <a className="share more" href="/reports">
              Reports
            </a>
          )}
        </div>
      )}

      {s && (
        <div className="dash-cols">
          <SalesChart s={s} unit={period.unit} />
          <div className="stack">
            <Ranking
              title="Top customers"
              rows={s.topCustomers}
              href={can('reports.view') ? (id) => `/statement?kind=customer&id=${id}` : undefined}
            />
            {s.bySeller && <Ranking title="Sales by seller" rows={s.bySeller} />}
          </div>
        </div>
      )}

      {(d?.cashToCollect || d?.payablesDue) && (
        <div className="dash-cols even">
          {d.cashToCollect && (
            <div className="card">
              <div className="head">
                <div>
                  <div className="lbl">Cash to collect (ETB)</div>
                  <div className="kpi">
                    <div className="v">{fmtMoney(d.cashToCollect.total)}</div>
                  </div>
                  <div className="muted small">
                    {fmtMoney(d.cashToCollect.overdue)} overdue · {d.cashToCollect.overdueCustomers} of{' '}
                    {d.cashToCollect.customers} customers late
                  </div>
                </div>
                {can('reports.view') && (
                  <a className="link" href="/receivables">
                    Receivables
                  </a>
                )}
              </div>
              {d.cashToCollect.top.length > 0 && (
                <table className="tbl" style={{ marginTop: 14 }}>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th className="num">Owed (ETB)</th>
                      <th className="num">Overdue (ETB)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.cashToCollect.top.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {can('reports.view') ? (
                            <a className="link" href={`/statement?kind=customer&id=${r.id}`}>
                              {r.name}
                            </a>
                          ) : (
                            r.name
                          )}
                        </td>
                        <td className="num">{fmtMoney(r.total)}</td>
                        <td className="num">{r.overdue === '0.00' ? '—' : fmtMoney(r.overdue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {d.payablesDue && (
            <div className="card">
              <div className="head">
                <div>
                  <div className="lbl">Payables due in {d.payablesDue.days} days (ETB)</div>
                  <div className="kpi">
                    <div className="v">{fmtMoney(d.payablesDue.total)}</div>
                  </div>
                  <div className="muted small">
                    {fmtMoney(d.payablesDue.overdue)} overdue · {d.payablesDue.vendors} vendor
                    {d.payablesDue.vendors === 1 ? '' : 's'}
                  </div>
                </div>
                {can('reports.view') && (
                  <a className="link" href="/payables">
                    Payables
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {d?.stockAlerts && (
        <div className="card">
          <div className="head">
            <h2 className="h">
              Stock alerts: {d.stockAlerts.outOfStock} out of stock, {d.stockAlerts.belowMinimum} below
              minimum
            </h2>
            <a className="link" href="/stock">
              Stock
            </a>
          </div>
          {d.stockAlerts.rows.length === 0 ? (
            <p className="muted">No stock alerts.</p>
          ) : (
            <table className="tbl">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Store</th>
                  <th className="num">On hand</th>
                  <th className="num">Minimum</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {d.stockAlerts.rows.map((r) => {
                  const out = /^0(\.0+)?$/.test(r.onHand);
                  return (
                    <tr key={`${r.item.id}-${r.store.id}`}>
                      <td>
                        <span className="sku">{r.item.sku}</span>
                        {r.item.name}
                      </td>
                      <td>{r.store.name}</td>
                      <td className="num">{fmtDec(r.onHand)}</td>
                      <td className="num">{r.minQty === null ? '—' : fmtDec(r.minQty)}</td>
                      <td>
                        <span className={`pill ${out ? 'bad' : 'warn'}`}>
                          {out ? 'Out of stock' : 'Low stock'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {(d?.fastMovers || d?.deliveries) && (
        <div className="dash-cols even">
          {d.fastMovers && (
            <div className="card">
              <div className="head">
                <h2 className="h">Fast movers, last 30 days</h2>
                <a className="link" href="/reports">
                  Reports
                </a>
              </div>
              {d.fastMovers.rows.length === 0 ? (
                <p className="muted">No sales in the last 30 days.</p>
              ) : (
                <table className="tbl">
                  <tbody>
                    {d.fastMovers.rows.map((r) => (
                      <tr key={r.item.id}>
                        <td>{r.item.name}</td>
                        <td className="num">{fmtDec(r.netQty)} units</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {d.deliveries && (
            <div className="card">
              <div className="head">
                <h2 className="h">Deliveries waiting ({d.deliveries.count})</h2>
                <a className="link" href="/purchase-orders">
                  Orders
                </a>
              </div>
              {d.deliveries.rows.length === 0 ? (
                <p className="muted">No open orders.</p>
              ) : (
                <table className="tbl">
                  <tbody>
                    {d.deliveries.rows.map((o) => (
                      <tr key={o.id}>
                        <td>
                          <a className="link" href={`/purchase-orders/${o.id}`}>
                            {o.number}
                          </a>
                          <div className="muted small">{o.vendor}</div>
                        </td>
                        <td className="num">
                          {fmtDec(o.received)} of {fmtDec(o.ordered)} received
                        </td>
                        <td>
                          {o.expected ? <DateText value={o.expected} /> : '—'}
                          {o.overdue && <span className="pill bad"> late</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
