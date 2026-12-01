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
import { t } from '@/lib/i18n';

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

// A function, so the names follow the screen language (D-151). `unit` = one bar of the chart.
const PERIODS = () =>
  [
    {
      days: 7,
      label: t('dashboard.list.days7'),
      long: t('dashboard.list.last7Days'),
      unit: t('dashboard.list.perDay'),
    },
    {
      days: 30,
      label: t('dashboard.list.days30'),
      long: t('dashboard.list.last30Days'),
      unit: t('dashboard.list.perDay'),
    },
    {
      days: 91,
      label: t('dashboard.list.weeks13'),
      long: t('dashboard.list.last13Weeks'),
      unit: t('dashboard.list.perWeek'),
    },
    {
      days: 364,
      label: t('dashboard.list.weeks52'),
      long: t('dashboard.list.last52Weeks'),
      unit: t('dashboard.list.per4Weeks'),
    },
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
  if (pct === null) return <span className="chg flat">{t('dashboard.list.noSalesBefore')}</span>;
  const down = pct.startsWith('-');
  const flat = /^-?0(\.0)?$/.test(pct);
  return (
    <span className={`chg ${flat ? 'flat' : down ? 'down' : 'up'}`}>
      {flat ? '' : down ? '▼ ' : '▲ '}
      {/* A period after almost no sales gives figures like 147279.1 %: shown as "over 999 %". */}
      {!down && Number(pct) >= 1000 ? t('dashboard.list.over999') : down ? pct.slice(1) : pct} %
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
          <div className="s-lbl">{t('common.totalEtb')}</div>
          <div className="s-val">{fmtMoney(s.total)}</div>
        </div>
        <div>
          <div className="s-lbl">{t('common.sales')}</div>
          <div className="s-val">{s.count}</div>
        </div>
        <div>
          <div className="s-lbl">{t('dashboard.list.averageSaleEtb')}</div>
          <div className="s-val">{avg === null ? '—' : fmtMoney(avg)}</div>
        </div>
      </div>
      <div className="chart-main">
        <h2 className="h">{t('dashboard.list.salesPer', { unit })}</h2>
        {s.count === 0 ? (
          <p className="muted">{t('dashboard.list.noSalesInThisPeriod')}</p>
        ) : (
          <>
            <div
              className="bars"
              role="img"
              aria-label={t('dashboard.list.salesPerHighestEtb', { unit, total: fmtMoney(max.total) })}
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
                      <strong>{t('dashboard.list.etb', { total: fmtMoney(b.total) })}</strong>{' '}
                      {t('dashboard.list.sale', { count: b.count })}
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
              <summary>{t('dashboard.list.showAsTable')}</summary>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t('dashboard.list.period')}</th>
                    <th className="num">{t('common.sales')}</th>
                    <th className="num">{t('common.totalEtb')}</th>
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
        <p className="muted">{t('dashboard.list.noSalesInThisPeriod')}</p>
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
                <span className="muted small"> {t('dashboard.list.sale', { count: r.count })}</span>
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
  const periods = PERIODS();
  const period = periods.find((p) => p.days === (s?.days ?? days)) ?? periods[1];
  const first = session?.user.fullName.split(' ')[0] ?? '';

  return (
    <div className="stack">
      <div className="dash-head">
        <div>
          <h1 className="dash-title">
            {t('dashboard.list.dashboard')} <strong>{t('dashboard.list.welcome', { first })}</strong>
          </h1>
        </div>
        {d?.sales && (
          <div className="seg" role="group" aria-label={t('dashboard.list.period')}>
            {periods.map((p) => (
              <button key={p.days} aria-pressed={p.days === days} onClick={() => setDays(p.days)}>
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <Alerts error={error} notice="" />
      {!d && !error && <p className="muted">{t('common.loading')}</p>}
      {empty && <div className="card muted">{t('dashboard.list.yourRoleHasNoDashboard')}</div>}

      {s && (
        <div className="hero-grid">
          <div className="card hero">
            <div className="lbl">{t('dashboard.list.sales', { long: period.long })}</div>
            <div className="big">
              <span className="cur">{t('dashboard.list.etb2')}</span>
              <span>
                {splitMoney(s.total)[0]}
                <span className="dec">{splitMoney(s.total)[1]}</span>
              </span>
              <Change pct={s.changePct} />
            </div>
            <div className="muted small">
              {t('dashboard.list.withoutTaxBeforeReturnsSale', {
                count: s.count,
              })}
            </div>
            <div className="muted small" style={{ marginTop: 4 }}>
              {t('dashboard.list.previous', {
                label: period.label,
                total: fmtMoney(s.previous.total),
                from: fmtDate(s.previous.from, cal),
                to: fmtDate(s.previous.to, cal),
              })}
            </div>
          </div>
          <div className="tiles">
            {s.topCustomers[0] && (
              <Tile
                label={t('dashboard.list.topCustomer')}
                value={s.topCustomers[0].name}
                note={t('dashboard.list.etb3', {
                  total: fmtMoney(s.topCustomers[0].total),
                  pct: s.topCustomers[0].pct,
                })}
              />
            )}
            <Tile
              label={t('dashboard.list.biggestSale')}
              tone="dark"
              value={s.biggestSale ? fmtMoney(s.biggestSale.total) : '—'}
              note={
                s.biggestSale
                  ? `${s.biggestSale.number} · ${s.biggestSale.customer}`
                  : t('dashboard.list.noSalesYet')
              }
              href={s.biggestSale ? `/sales/${s.biggestSale.id}` : undefined}
            />
            {d?.grossMargin && (
              <Tile
                label={t('dashboard.list.grossMargin')}
                tone="accent"
                value={d.grossMargin.pct === null ? '—' : `${d.grossMargin.pct} %`}
                note={t('dashboard.list.etbOnFifoCost', { margin: fmtMoney(d.grossMargin.margin) })}
              />
            )}
            {d?.stockValue !== undefined && (
              <Tile
                label={t('dashboard.list.stockValueEtb')}
                value={fmtMoney(d.stockValue)}
                note={t('dashboard.list.atFifoBatchCostToday')}
                href="/stock"
              />
            )}
          </div>
        </div>
      )}

      {s && s.byStore.length > 0 && (
        <div className="sharebar" aria-label={t('dashboard.list.salesByStore')}>
          {s.byStore.map((st) => (
            <div key={st.id} className="share" style={{ flexGrow: Math.max(Number(st.pct), 8) }}>
              <span className="nm">{st.name}</span>
              <span className="amt">{fmtMoney(st.total)}</span>
              <span className="pc">{st.pct} %</span>
            </div>
          ))}
          {can('reports.view') && (
            <a className="share more" href="/reports">
              {t('common.reports')}
            </a>
          )}
        </div>
      )}

      {s && (
        <div className="dash-cols">
          <SalesChart s={s} unit={period.unit} />
          <div className="stack">
            <Ranking
              title={t('dashboard.list.topCustomers')}
              rows={s.topCustomers}
              href={can('reports.view') ? (id) => `/statement?kind=customer&id=${id}` : undefined}
            />
            {s.bySeller && <Ranking title={t('dashboard.list.salesBySeller')} rows={s.bySeller} />}
          </div>
        </div>
      )}

      {(d?.cashToCollect || d?.payablesDue) && (
        <div className="dash-cols even">
          {d.cashToCollect && (
            <div className="card">
              <div className="head">
                <div>
                  <div className="lbl">{t('dashboard.list.cashToCollectEtb')}</div>
                  <div className="kpi">
                    <div className="v">{fmtMoney(d.cashToCollect.total)}</div>
                  </div>
                  <div className="muted small">
                    {t('dashboard.list.overdueOfCustomersLate', {
                      overdue: fmtMoney(d.cashToCollect.overdue),
                      overdueCustomers: d.cashToCollect.overdueCustomers,
                      customers: d.cashToCollect.customers,
                    })}
                  </div>
                </div>
                {can('reports.view') && (
                  <a className="link" href="/receivables">
                    {t('common.receivables')}
                  </a>
                )}
              </div>
              {d.cashToCollect.top.length > 0 && (
                <table className="tbl" style={{ marginTop: 14 }}>
                  <thead>
                    <tr>
                      <th>{t('common.customer')}</th>
                      <th className="num">{t('common.owedEtb')}</th>
                      <th className="num">{t('dashboard.list.overdueEtb')}</th>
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
                  <div className="lbl">
                    {t('dashboard.list.payablesDueInDaysEtb', { days: d.payablesDue.days })}
                  </div>
                  <div className="kpi">
                    <div className="v">{fmtMoney(d.payablesDue.total)}</div>
                  </div>
                  <div className="muted small">
                    {t('dashboard.list.overdueVendor', {
                      overdue: fmtMoney(d.payablesDue.overdue),
                      count: d.payablesDue.vendors,
                    })}
                  </div>
                </div>
                {can('reports.view') && (
                  <a className="link" href="/payables">
                    {t('common.payables')}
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
              {t('dashboard.list.stockAlertsOutOfStock', {
                outOfStock: d.stockAlerts.outOfStock,
                belowMinimum: d.stockAlerts.belowMinimum,
              })}
            </h2>
            <a className="link" href="/stock">
              {t('common.stock')}
            </a>
          </div>
          {d.stockAlerts.rows.length === 0 ? (
            <p className="muted">{t('dashboard.list.noStockAlerts')}</p>
          ) : (
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t('common.item')}</th>
                  <th>{t('common.store')}</th>
                  <th className="num">{t('common.onHand')}</th>
                  <th className="num">{t('dashboard.list.minimum')}</th>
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
                          {out ? t('dashboard.list.outOfStock') : t('dashboard.list.lowStock')}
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
                <h2 className="h">{t('dashboard.list.fastMoversLast30Days')}</h2>
                <a className="link" href="/reports">
                  {t('common.reports')}
                </a>
              </div>
              {d.fastMovers.rows.length === 0 ? (
                <p className="muted">{t('dashboard.list.noSalesInTheLast')}</p>
              ) : (
                <table className="tbl">
                  <tbody>
                    {d.fastMovers.rows.map((r) => (
                      <tr key={r.item.id}>
                        <td>{r.item.name}</td>
                        <td className="num">{t('dashboard.list.units', { netQty: fmtDec(r.netQty) })}</td>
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
                <h2 className="h">{t('dashboard.list.deliveriesWaiting', { count: d.deliveries.count })}</h2>
                <a className="link" href="/purchase-orders">
                  {t('dashboard.list.orders')}
                </a>
              </div>
              {d.deliveries.rows.length === 0 ? (
                <p className="muted">{t('dashboard.list.noOpenOrders')}</p>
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
                          {t('dashboard.list.ofReceived', {
                            received: fmtDec(o.received),
                            ordered: fmtDec(o.ordered),
                          })}
                        </td>
                        <td>
                          {o.expected ? <DateText value={o.expected} /> : '—'}
                          {o.overdue && <span className="pill bad"> {t('dashboard.list.late')}</span>}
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
