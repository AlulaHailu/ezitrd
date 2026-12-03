'use client';
// Dashboard (dashboard.view, D-51; layout D-154 after the owner's reference "Dashboard 4"). The server sends only
// the widgets this user's permissions allow, so a storekeeper sees stock and deliveries, a seller sales, cash to
// collect and stock, a manager everything. Cost, margin and stock value need reports.cost_margin; sales by seller
// needs reports.view. Sales = posted sales without tax, before returns, over the chosen period (7 / 30 days,
// 13 / 52 weeks ending today) compared with the same number of days just before.
import { D } from '@ezitrd/shared';
import { isValidElement, useEffect, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '@/components/Icon';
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

/**
 * Display only: amounts are parsed to numbers here to place lines and arcs, never to calculate money (every figure
 * shown as text is the server's string, or summed with decimal.js).
 */
const num = (s: string) => Number(s);

/** Round axis top and step so 4 grid lines land on easy numbers (2.5k, 5k, 7.5k, 10k). */
function niceScale(max: number): { top: number; step: number } {
  if (!(max > 0)) return { top: 4, step: 1 };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = [1, 2, 2.5, 5, 10].find((x) => x * mag >= raw) ?? 10;
  return { top: f * mag * 4, step: f * mag };
}
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

function Change({ pct, label }: { pct: string | null; label?: string }) {
  if (pct === null) return <span className="chg flat">{t('dashboard.list.noSalesBefore')}</span>;
  const down = pct.startsWith('-');
  const flat = /^-?0(\.0)?$/.test(pct);
  return (
    <span className={`chg ${flat ? 'flat' : down ? 'down' : 'up'}`}>
      {flat ? '' : down ? '↓ ' : '↑ '}
      {/* A period after almost no sales gives figures like 147279.1 %: shown as "over 999 %". */}
      {!down && Number(pct) >= 1000 ? t('dashboard.list.over999') : down ? pct.slice(1) : pct} %
      {label && <span className="chg-lbl"> {label}</span>}
    </span>
  );
}

/** A figure card as in the reference: icon + label on top, an inner panel with the value, a note and a period. */
function Kpi({
  icon,
  label,
  value,
  left,
  right,
  href,
}: {
  icon: IconName;
  label: string;
  value: string;
  left?: ReactNode;
  right?: string;
  href?: string;
}) {
  return (
    <div className="kpi-card">
      <div className="kpi-top">
        <Icon name={icon} />
        <span className="kpi-lbl">{label}</span>
        {href && (
          <a className="kpi-go" href={href} aria-label={label}>
            <Icon name="arrowRight" size={16} />
          </a>
        )}
      </div>
      <div className="kpi-panel">
        <div className="kpi-val" title={value}>
          {value}
        </div>
        <div className="kpi-foot">
          <span>{left}</span>
          {right && <span className="muted">{right}</span>}
        </div>
      </div>
    </div>
  );
}

/** Line with a soft area under it; crosshair + tooltip on hover, arrow keys move it; a table view under it. */
function SalesChart({ s, unit, periodLabel }: { s: Sales; unit: string; periodLabel: string }) {
  const cal = useCalendar();
  const [hover, setHover] = useState<number | null>(null);
  const n = s.buckets.length;
  const { top, step } = niceScale(Math.max(...s.buckets.map((b) => num(b.total)), 0));
  const x = (i: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const y = (b: Bucket) => 100 - (num(b.total) / top) * 100;
  const line = s.buckets
    .map((b, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)},${y(b).toFixed(2)}`)
    .join(' ');
  const area = `${line} L${x(n - 1).toFixed(2)},100 L${x(0).toFixed(2)},100 Z`;
  const range = (b: Bucket) =>
    b.from === b.to ? fmtDate(b.from, cal) : `${fmtDate(b.from, cal)} – ${fmtDate(b.to, cal)}`;
  // About 5 date labels, counted back from the last bucket so the last one (today) always has its label.
  const labelEvery = Math.max(1, Math.ceil(n / 5));
  const avg =
    s.count === 0 ? null : new D(s.total).div(s.count).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
  const max = s.buckets.reduce((m, b) => (num(b.total) > num(m.total) ? b : m), s.buckets[0]!);
  const h = hover === null ? null : s.buckets[hover]!;
  return (
    <div className="card chart2">
      <div className="card-top">
        <h2 className="h">
          <Icon name="reports" />
          {t('dashboard.list.salesPer', { unit })}
        </h2>
      </div>
      <div className="chart-stats">
        <div>
          <div className="cs-val">
            {fmtMoney(s.total)} <span className="cs-unit">{t('dashboard.list.etb2')}</span>
          </div>
          <Change pct={s.changePct} label={t('dashboard.list.vsPrevious', { label: periodLabel })} />
        </div>
        <div>
          <div className="cs-val">
            {s.count} <span className="cs-unit">{t('common.sales')}</span>
          </div>
          <span className="muted small">
            {t('dashboard.list.averageSaleEtb')}: {avg === null ? '—' : fmtMoney(avg)}
          </span>
        </div>
        {s.biggestSale && (
          <div>
            <div className="cs-val">
              <a className="plain" href={`/sales/${s.biggestSale.id}`}>
                {fmtMoney(s.biggestSale.total)}
              </a>{' '}
              <span className="cs-unit">{t('dashboard.list.etb2')}</span>
            </div>
            <span className="muted small">
              {t('dashboard.list.biggestSale')} · {s.biggestSale.number} · {s.biggestSale.customer}
            </span>
          </div>
        )}
      </div>
      {s.count === 0 ? (
        <p className="muted">{t('dashboard.list.noSalesInThisPeriod')}</p>
      ) : (
        <>
          <div
            className="area"
            role="img"
            tabIndex={0}
            aria-label={t('dashboard.list.salesPerHighestEtb', { unit, total: fmtMoney(max.total) })}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') setHover((v) => (v === null ? 0 : Math.min(n - 1, v + 1)));
              if (e.key === 'ArrowLeft') setHover((v) => (v === null ? n - 1 : Math.max(0, v - 1)));
              if (e.key === 'Escape') setHover(null);
            }}
            onBlur={() => setHover(null)}
          >
            <div className="area-y" aria-hidden="true">
              {[4, 3, 2, 1, 0].map((k) => (
                <span key={k} style={{ top: `${100 - k * 25}%` }}>
                  {compact.format(step * k)}
                </span>
              ))}
            </div>
            <div className="area-plot">
              {[4, 3, 2, 1].map((k) => (
                <div key={k} className="area-grid" style={{ top: `${100 - k * 25}%` }} />
              ))}
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id="area-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="var(--brand)" stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                <path d={area} fill="url(#area-fill)" />
                <path
                  d={line}
                  fill="none"
                  stroke="var(--brand)"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              {hover !== null && h && (
                <>
                  <div className="area-cross" style={{ left: `${x(hover)}%` }} />
                  <div className="area-dot" style={{ left: `${x(hover)}%`, top: `${y(h)}%` }} />
                  <div
                    className={`area-tip${x(hover) > 60 ? ' flip' : ''}`}
                    style={{ left: `${x(hover)}%`, top: `${Math.min(y(h), 70)}%` }}
                  >
                    <div className="muted small">{range(h)}</div>
                    <strong>{t('dashboard.list.etb', { total: fmtMoney(h.total) })}</strong>{' '}
                    <span className="muted small">{t('dashboard.list.sale', { count: h.count })}</span>
                  </div>
                </>
              )}
              <div className="area-hit">
                {s.buckets.map((b, i) => (
                  <span key={b.from} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
                ))}
              </div>
            </div>
          </div>
          <div className="area-x" aria-hidden="true">
            {s.buckets.map((b, i) =>
              (n - 1 - i) % labelEvery === 0 ? (
                <span key={b.from} className={i === n - 1 ? 'last' : 'mid'} style={{ left: `${x(i)}%` }}>
                  {fmtDate(b.from, cal)}
                </span>
              ) : null,
            )}
          </div>
          <details className="as-table">
            <summary>{t('dashboard.list.showAsTable')}</summary>
            <table className="tbl" data-keep-table>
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
  );
}

// Store colours: validated categorical order (dataviz palette, light surface; contrast relief = the legend with
// names and figures). A store keeps its colour while the ranking changes: colour by name order, not by rank.
const STORE_COLOURS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#6a4ce2', '#ee7fac'];
const OTHER_COLOUR = '#9aa1aa';

function StoreDonut({ s, canReports }: { s: Sales; canReports: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  // At most 6 slices: the 5 biggest stores and "Other stores" when there are more than 6.
  const shown = s.byStore.length > 6 ? s.byStore.slice(0, 5) : s.byStore;
  const rest = s.byStore.slice(shown.length);
  const slices: (Share & { colour: string })[] = [];
  const byName = [...shown].sort((a, b) => a.name.localeCompare(b.name));
  for (const st of shown) slices.push({ ...st, colour: STORE_COLOURS[byName.indexOf(st)]! });
  if (rest.length > 0) {
    const total = rest.reduce((sum, r) => sum.plus(r.total), new D(0));
    const pct = rest.reduce((sum, r) => sum.plus(r.pct), new D(0));
    slices.push({
      id: 'other',
      name: t('dashboard.list.otherStores'),
      total: total.toFixed(2),
      count: rest.reduce((c, r) => c + r.count, 0),
      pct: pct.toFixed(1),
      colour: OTHER_COLOUR,
    });
  }
  const R = 46;
  const C = 2 * Math.PI * R;
  const sum = slices.reduce((v, x) => v + num(x.total), 0);
  const gap = slices.length > 1 ? 1.5 : 0;
  let start = 0;
  const focus = slices.find((x) => x.id === hover);
  return (
    <div className="card">
      <div className="card-top">
        <h2 className="h">
          <Icon name="stores" />
          {t('dashboard.list.salesByStore')}
        </h2>
        {canReports && (
          <a className="link small" href="/reports">
            {t('common.reports')}
          </a>
        )}
      </div>
      <div className="donut">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r={R} fill="none" stroke="#eef0f2" strokeWidth="14" />
          {sum > 0 &&
            slices.map((x) => {
              const len = (num(x.total) / sum) * C;
              const el = (
                <circle
                  key={x.id}
                  cx="60"
                  cy="60"
                  r={R}
                  fill="none"
                  stroke={x.colour}
                  strokeWidth={hover === x.id ? 17 : 14}
                  strokeDasharray={`${Math.max(len - gap, 0.01)} ${C}`}
                  strokeDashoffset={-start}
                  transform="rotate(-90 60 60)"
                  onMouseEnter={() => setHover(x.id)}
                  onMouseLeave={() => setHover(null)}
                />
              );
              start += len;
              return el;
            })}
        </svg>
        <div className="donut-mid">
          <strong>{focus ? `${focus.pct} %` : compact.format(num(s.total))}</strong>
          <span className="muted small">{focus ? focus.name : t('dashboard.list.total')}</span>
        </div>
      </div>
      <ul className="legend">
        {slices.map((x) => (
          <li
            key={x.id}
            className={hover === x.id ? 'on' : ''}
            onMouseEnter={() => setHover(x.id)}
            onMouseLeave={() => setHover(null)}
          >
            <span className="sw" style={{ background: x.colour }} aria-hidden="true" />
            <span className="nm">{x.name}</span>
            <span className="amt">
              {fmtMoney(x.total)} <span className="muted">({x.pct} %)</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ranking with segmented bars (share of all sales in the period), as "Top Delay Factors" in the reference. */
function Ranking({
  title,
  icon,
  rows,
  href,
}: {
  title: string;
  icon: IconName;
  rows: Share[];
  href?: (id: string) => string;
}) {
  return (
    <div className="card">
      <div className="card-top">
        <h2 className="h">
          <Icon name={icon} />
          {title}
        </h2>
      </div>
      {rows.length === 0 ? (
        <p className="muted">{t('dashboard.list.noSalesInThisPeriod')}</p>
      ) : (
        <ul className="seg-rank">
          {rows.map((r) => (
            <li key={r.id}>
              <div className="sr-top">
                <span className="nm">
                  {href ? (
                    <a className="plain" href={href(r.id)}>
                      {r.name}
                    </a>
                  ) : (
                    r.name
                  )}
                </span>
                <span className="amt">
                  {fmtMoney(r.total)} <span className="muted">({r.pct} %)</span>
                </span>
              </div>
              <div className="segbar" aria-hidden="true">
                <i style={{ width: `${Math.min(100, num(r.pct))}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Two cards side by side (wide + narrow), or one across the page when the other is not there. */
function Pair({ wide, narrow, even }: { wide: ReactNode; narrow: ReactNode; even?: boolean }) {
  if (!wide && !narrow) return null;
  if (!wide || !narrow) return <>{wide || narrow}</>;
  return (
    <div className={`dash-cols${even ? ' even' : ''}`}>
      {wide}
      {narrow}
    </div>
  );
}

function greeting(first: string): string {
  const hour = new Date().getHours();
  if (hour < 12) return t('dashboard.list.goodMorning', { first });
  if (hour < 18) return t('dashboard.list.goodAfternoon', { first });
  return t('dashboard.list.goodEvening', { first });
}

const isZero = (s: string) => /^0(\.0+)?$/.test(s);

export default function DashboardPage() {
  const { session, can } = useSession();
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
  const canReports = can('reports.view');

  // "Needs attention" line: built only from widgets this user can see.
  const note: ReactNode[] = [];
  if (d?.stockAlerts && d.stockAlerts.outOfStock > 0)
    note.push(
      <a key="out" href="/stock">
        {t('dashboard.list.noteOutOfStock', { n: d.stockAlerts.outOfStock })}
      </a>,
    );
  if (d?.stockAlerts && d.stockAlerts.belowMinimum > 0)
    note.push(
      <a key="low" href="/stock">
        {t('dashboard.list.noteBelowMinimum', { n: d.stockAlerts.belowMinimum })}
      </a>,
    );
  const late = d?.deliveries?.rows.filter((o) => o.overdue).length ?? 0;
  if (late > 0)
    note.push(
      <a key="late" href="/purchase-orders">
        {t('dashboard.list.noteLateDeliveries', { n: late })}
      </a>,
    );
  if (d?.cashToCollect && !isZero(d.cashToCollect.overdue)) {
    const text = t('dashboard.list.noteOverdue', {
      overdue: fmtMoney(d.cashToCollect.overdue),
      n: d.cashToCollect.overdueCustomers,
    });
    note.push(
      canReports ? (
        <a key="ar" href="/receivables">
          {text}
        </a>
      ) : (
        <span key="ar">{text}</span>
      ),
    );
  }
  if (d?.payablesDue && !isZero(d.payablesDue.overdue)) {
    const text = t('dashboard.list.noteVendorsOverdue', { overdue: fmtMoney(d.payablesDue.overdue) });
    note.push(
      canReports ? (
        <a key="ap" href="/payables">
          {text}
        </a>
      ) : (
        <span key="ap">{text}</span>
      ),
    );
  }
  const watched = d && (d.stockAlerts || d.deliveries || d.cashToCollect || d.payablesDue);

  // Up to four figure cards, in this order, from what the user may see.
  const kpis: ReactNode[] = [];
  if (s)
    kpis.push(
      <Kpi
        key="sales"
        icon="sales"
        label={t('dashboard.list.sales', { long: period.long })}
        value={fmtMoney(s.total)}
        left={<Change pct={s.changePct} />}
        right={t('dashboard.list.salesN', { n: s.count })}
        href={can('sales.view') ? '/sales' : undefined}
      />,
    );
  if (d?.cashToCollect)
    kpis.push(
      <Kpi
        key="ar"
        icon="receivables"
        label={t('dashboard.list.cashToCollectEtb')}
        value={fmtMoney(d.cashToCollect.total)}
        left={
          <span className={isZero(d.cashToCollect.overdue) ? 'muted' : 'neg'}>
            {t('dashboard.list.overdueShort', { overdue: fmtMoney(d.cashToCollect.overdue) })}
          </span>
        }
        right={t('dashboard.list.customersN', { n: d.cashToCollect.customers })}
        href={canReports ? '/receivables' : undefined}
      />,
    );
  if (d?.grossMargin)
    kpis.push(
      <Kpi
        key="gm"
        icon="margin"
        label={t('dashboard.list.grossMargin')}
        value={d.grossMargin.pct === null ? '—' : `${d.grossMargin.pct} %`}
        left={
          <span className="muted">
            {t('dashboard.list.etbOnFifoCost', { margin: fmtMoney(d.grossMargin.margin) })}
          </span>
        }
      />,
    );
  if (d?.stockValue !== undefined)
    kpis.push(
      <Kpi
        key="sv"
        icon="stock"
        label={t('dashboard.list.stockValueEtb')}
        value={fmtMoney(d.stockValue)}
        left={<span className="muted">{t('dashboard.list.atFifoBatchCostToday')}</span>}
        href={can('stock.view') ? '/stock' : undefined}
      />,
    );
  if (d?.payablesDue)
    kpis.push(
      <Kpi
        key="ap"
        icon="payables"
        label={t('dashboard.list.payablesDueInDaysEtb', { days: d.payablesDue.days })}
        value={fmtMoney(d.payablesDue.total)}
        left={
          <span className={isZero(d.payablesDue.overdue) ? 'muted' : 'neg'}>
            {t('dashboard.list.overdueShort', { overdue: fmtMoney(d.payablesDue.overdue) })}
          </span>
        }
        href={canReports ? '/payables' : undefined}
      />,
    );
  if (d?.stockAlerts)
    kpis.push(
      <Kpi
        key="sa"
        icon="alert"
        label={t('dashboard.list.outOfStock')}
        value={String(d.stockAlerts.outOfStock)}
        left={
          <span className="muted">
            {t('dashboard.list.noteBelowMinimum', { n: d.stockAlerts.belowMinimum })}
          </span>
        }
        href="/stock"
      />,
    );

  // Payables have their own card when they did not make the first four figure cards.
  const payablesShown = kpis.slice(0, 4).some((k) => isValidElement(k) && k.key === 'ap');
  const payablesCard = d?.payablesDue && !payablesShown && (
    <div className="card">
      <div className="card-top">
        <h2 className="h">
          <Icon name="payables" />
          {t('dashboard.list.payablesDueInDaysEtb', { days: d.payablesDue.days })}
        </h2>
        {canReports && (
          <a className="link small" href="/payables">
            {t('common.payables')}
          </a>
        )}
      </div>
      <div className="kpi-val">{fmtMoney(d.payablesDue.total)}</div>
      <p className="muted small" style={{ margin: '6px 0 0' }}>
        {t('dashboard.list.overdueVendor', {
          overdue: fmtMoney(d.payablesDue.overdue),
          count: d.payablesDue.vendors,
        })}
      </p>
    </div>
  );

  const stockCard = d?.stockAlerts && (
    <div className="card">
      <div className="card-top">
        <h2 className="h">
          <Icon name="alert" />
          {t('dashboard.list.stockAlertsOutOfStock', {
            outOfStock: d.stockAlerts.outOfStock,
            belowMinimum: d.stockAlerts.belowMinimum,
          })}
        </h2>
        <a className="link small" href="/stock">
          {t('common.stock')}
        </a>
      </div>
      {d.stockAlerts.rows.length === 0 ? (
        <p className="muted">{t('dashboard.list.noStockAlerts')}</p>
      ) : (
        <div className="tbl-wrap boxed">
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
                const out = isZero(r.onHand);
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
        </div>
      )}
    </div>
  );

  const rankings = s && (
    <div className="stack">
      <Ranking
        title={t('dashboard.list.topCustomers')}
        icon="customers"
        rows={s.topCustomers}
        href={canReports ? (id) => `/statement?kind=customer&id=${id}` : undefined}
      />
      {s.bySeller && <Ranking title={t('dashboard.list.salesBySeller')} icon="users" rows={s.bySeller} />}
    </div>
  );

  const owes = d?.cashToCollect && d.cashToCollect.top.length > 0 && (
    <div className="card">
      <div className="card-top">
        <h2 className="h">
          <Icon name="receivables" />
          {t('dashboard.list.whoOwesMost')}
        </h2>
        {canReports && (
          <a className="link small" href="/receivables">
            {t('common.receivables')}
          </a>
        )}
      </div>
      <p className="muted small" style={{ margin: '0 0 10px' }}>
        {t('dashboard.list.overdueOfCustomersLate', {
          overdue: fmtMoney(d.cashToCollect.overdue),
          overdueCustomers: d.cashToCollect.overdueCustomers,
          customers: d.cashToCollect.customers,
        })}
      </p>
      <div className="tbl-wrap boxed">
        <table className="tbl">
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
                  {canReports ? (
                    <a className="link" href={`/statement?kind=customer&id=${r.id}`}>
                      {r.name}
                    </a>
                  ) : (
                    r.name
                  )}
                </td>
                <td className="num">{fmtMoney(r.total)}</td>
                <td className="num">{isZero(r.overdue) ? '—' : fmtMoney(r.overdue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  const fast = d?.fastMovers && (
    <div className="card">
      <div className="card-top">
        <h2 className="h">
          <Icon name="margin" />
          {t('dashboard.list.fastMoversLast30Days')}
        </h2>
        {canReports && (
          <a className="link small" href="/reports">
            {t('common.reports')}
          </a>
        )}
      </div>
      {d.fastMovers.rows.length === 0 ? (
        <p className="muted">{t('dashboard.list.noSalesInTheLast')}</p>
      ) : (
        <ol className="fast">
          {d.fastMovers.rows.map((r, i) => (
            <li key={r.item.id}>
              <span className="rk">{i + 1}</span>
              <span className="nm">{r.item.name}</span>
              <span className="amt">{t('dashboard.list.units', { netQty: fmtDec(r.netQty) })}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );

  const deliveries = d?.deliveries && (
    <div className="card">
      <div className="card-top">
        <h2 className="h">
          <Icon name="truck" />
          {t('dashboard.list.deliveriesWaiting', { count: d.deliveries.count })}
        </h2>
        <a className="link small" href="/purchase-orders">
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
  );

  return (
    <div className="stack dash">
      <div className="dash-head">
        <div>
          <h1 className="dash-title">{greeting(first)}</h1>
          <p className="dash-sub">{t('dashboard.list.pulse')}</p>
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

      {watched && (
        <div className={`dash-note${note.length === 0 ? ' calm' : ''}`} role="status">
          <Icon name="sparkle" />
          {note.length === 0 ? (
            <span>{t('dashboard.list.allClear')}</span>
          ) : (
            <span>
              <strong>{t('dashboard.list.noteTitle')}</strong>{' '}
              {note.map((part, i) => (
                <span key={i}>
                  {i > 0 && ' · '}
                  {part}
                </span>
              ))}
            </span>
          )}
        </div>
      )}

      {kpis.length > 0 && <div className="kpi-row">{kpis.slice(0, 4)}</div>}

      {s && (
        <Pair
          wide={<SalesChart s={s} unit={period.unit} periodLabel={period.label} />}
          narrow={s.byStore.length > 0 && <StoreDonut s={s} canReports={canReports} />}
        />
      )}

      <Pair wide={stockCard} narrow={rankings} />
      <Pair wide={owes} narrow={payablesCard} even />
      <Pair wide={fast} narrow={deliveries} even />
    </div>
  );
}
