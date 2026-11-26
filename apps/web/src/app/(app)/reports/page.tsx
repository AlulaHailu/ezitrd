'use client';
// Reports (reports.view, Phase 5, D-139): fast movers, ABC classification, slow and dead stock.
// Quantities are in the item's base unit; revenue is after discount and without tax; customer returns are taken
// off. Cost, margin and stock value show only with reports.cost_margin (the server leaves them out otherwise).
import { useEffect, useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { DateInput, DateText } from '@/lib/dates';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtDec, fmtMoney } from '@/lib/ui';

type Tab = 'fast' | 'abc' | 'slow';
interface ItemRef {
  id: string;
  sku: string;
  name: string;
}
interface Fast {
  from: string;
  to: string;
  days: number;
  rows: {
    item: ItemRef;
    qtySold: string;
    qtyReturned: string;
    netQty: string;
    revenue: string;
    cost?: string;
    margin?: string;
    perDay: string;
    onHand: string;
    daysOfCover: number;
  }[];
}
interface Abc {
  from: string;
  to: string;
  total: string;
  thresholds: { A: number; B: number };
  counts: { A: number; B: number; C: number };
  rows: {
    item: ItemRef;
    netQty: string;
    revenue: string;
    share: string;
    cumulative: string;
    class: 'A' | 'B' | 'C';
  }[];
}
interface Slow {
  asOf: string;
  slowDays: number;
  deadDays: number;
  counts: { slow: number; dead: number };
  totals?: { slowValue: string; deadValue: string };
  rows: {
    item: ItemRef;
    status: 'slow' | 'dead';
    lastSaleDate: string | null;
    oldestStockDate: string;
    daysIdle: number;
    onHand: string;
    value?: string;
  }[];
}

const CLASS_PILL = { A: 'ok', B: 'info', C: 'mute' } as const;

export default function ReportsPage() {
  const { can } = useSession();
  const allowed = can('reports.view');
  const [tab, setTab] = useState<Tab>('fast');
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);
  const [storeId, setStoreId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [slowDays, setSlowDays] = useState('30');
  const [deadDays, setDeadDays] = useState('90');
  const [fast, setFast] = useState<Fast | null>(null);
  const [abc, setAbc] = useState<Abc | null>(null);
  const [slow, setSlow] = useState<Slow | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!allowed) return;
    api<{ stores: { id: string; name: string }[] }>('/api/stores')
      .then((r) => setStores(r.stores))
      .catch(() => setStores([]));
  }, [allowed]);

  // Changing the tab starts again from that report's own default period.
  useEffect(() => {
    setFrom('');
    setTo('');
  }, [tab]);

  useEffect(() => {
    if (!allowed) return;
    setError('');
    const qs = new URLSearchParams();
    if (storeId) qs.set('storeId', storeId);
    if (tab !== 'slow') {
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
    } else {
      qs.set('slowDays', slowDays || '30');
      qs.set('deadDays', deadDays || '90');
    }
    const url = {
      fast: '/api/reports/fast-movers',
      abc: '/api/reports/abc',
      slow: '/api/reports/slow-stock',
    }[tab];
    let latest = true; // only the reply for the current filters may update the screen
    api<Fast | Abc | Slow>(`${url}?${qs}`)
      .then((r) => {
        if (!latest) return;
        if (tab === 'fast') setFast(r as Fast);
        else if (tab === 'abc') setAbc(r as Abc);
        else setSlow(r as Slow);
        if (tab !== 'slow' && !from) {
          setFrom((r as Fast).from);
          setTo((r as Fast).to);
        }
      })
      .catch((e) => latest && setError(errorText(e)));
    return () => {
      latest = false;
    };
  }, [allowed, tab, storeId, from, to, slowDays, deadDays]);

  if (!allowed) return <NoAccess />;
  const cost = can('reports.cost_margin');
  return (
    <div className="stack">
      <h1>Reports</h1>
      <div className="tabs" role="tablist">
        {(
          [
            ['fast', 'Fast movers'],
            ['abc', 'ABC classification'],
            ['slow', 'Slow and dead stock'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            className={tab === k ? 'active' : ''}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>
      <Alerts error={error} notice="" />
      <div className="card stack">
        <div className="row">
          {stores.length > 1 && (
            <Field label="Store" grow={false} width={200}>
              <select
                className="in"
                value={storeId}
                onChange={(e) => setStoreId(e.target.value)}
                aria-label="Store"
              >
                <option value="">All stores</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {tab !== 'slow' ? (
            <>
              <Field label="From" grow={false} width={200}>
                <DateInput label="From" value={from} onChange={setFrom} />
              </Field>
              <Field label="To" grow={false} width={200}>
                <DateInput label="To" value={to} onChange={setTo} />
              </Field>
            </>
          ) : (
            <>
              <Field label="Slow after (days without a sale)" grow={false} width={240}>
                <input
                  className="in"
                  inputMode="numeric"
                  value={slowDays}
                  onChange={(e) => setSlowDays(e.target.value.replace(/\D/g, ''))}
                />
              </Field>
              <Field label="Dead after (days)" grow={false} width={180}>
                <input
                  className="in"
                  inputMode="numeric"
                  value={deadDays}
                  onChange={(e) => setDeadDays(e.target.value.replace(/\D/g, ''))}
                />
              </Field>
            </>
          )}
        </div>

        {tab === 'fast' && fast && (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Sold minus returned over {fast.days} days. Days of cover = how long the stock on hand lasts at
              this pace.
            </p>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Sold</th>
                    <th className="num">Returned</th>
                    <th className="num">Net</th>
                    <th className="num">Per day</th>
                    <th className="num">Revenue (ETB)</th>
                    {cost && <th className="num">Cost (ETB)</th>}
                    {cost && <th className="num">Margin (ETB)</th>}
                    <th className="num">On hand</th>
                    <th className="num">Days of cover</th>
                  </tr>
                </thead>
                <tbody>
                  {fast.rows.map((r) => (
                    <tr key={r.item.id}>
                      <td>
                        {r.item.name} <span className="muted small">{r.item.sku}</span>
                      </td>
                      <td className="num">{fmtDec(r.qtySold)}</td>
                      <td className="num">{fmtDec(r.qtyReturned)}</td>
                      <td className="num">
                        <strong>{fmtDec(r.netQty)}</strong>
                      </td>
                      <td className="num">{fmtDec(r.perDay)}</td>
                      <td className="num">{fmtMoney(r.revenue)}</td>
                      {cost && <td className="num">{fmtMoney(r.cost)}</td>}
                      {cost && <td className="num">{fmtMoney(r.margin)}</td>}
                      <td className="num">{fmtDec(r.onHand)}</td>
                      <td className="num">{r.daysOfCover}</td>
                    </tr>
                  ))}
                  {fast.rows.length === 0 && (
                    <tr>
                      <td colSpan={10} className="muted">
                        No sales in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === 'abc' && abc && (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Items ranked by revenue. A = the items that bring the first {abc.thresholds.A} % of revenue, B =
              up to {abc.thresholds.B} %, C = the rest. Total {fmtMoney(abc.total)} ETB · A {abc.counts.A} · B{' '}
              {abc.counts.B} · C {abc.counts.C} items.
            </p>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Class</th>
                    <th>Item</th>
                    <th className="num">Net quantity</th>
                    <th className="num">Revenue (ETB)</th>
                    <th className="num">Share</th>
                    <th className="num">Cumulative</th>
                  </tr>
                </thead>
                <tbody>
                  {abc.rows.map((r) => (
                    <tr key={r.item.id}>
                      <td>
                        <span className={`pill ${CLASS_PILL[r.class]}`}>{r.class}</span>
                      </td>
                      <td>
                        {r.item.name} <span className="muted small">{r.item.sku}</span>
                      </td>
                      <td className="num">{fmtDec(r.netQty)}</td>
                      <td className="num">{fmtMoney(r.revenue)}</td>
                      <td className="num">{r.share} %</td>
                      <td className="num">{r.cumulative} %</td>
                    </tr>
                  ))}
                  {abc.rows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="muted">
                        No sales in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === 'slow' && slow && (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Items with stock and no sale for {slow.slowDays}+ days (slow) or {slow.deadDays}+ days (dead),
              counted from the later of the last sale and the oldest stock on hand. {slow.counts.slow} slow,{' '}
              {slow.counts.dead} dead
              {slow.totals &&
                ` · tied up: ${fmtMoney(slow.totals.slowValue)} ETB slow, ${fmtMoney(slow.totals.deadValue)} ETB dead`}
              .
            </p>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th></th>
                    <th className="num">Days without a sale</th>
                    <th>Last sale</th>
                    <th>Oldest stock</th>
                    <th className="num">On hand</th>
                    {cost && <th className="num">Value (ETB)</th>}
                  </tr>
                </thead>
                <tbody>
                  {slow.rows.map((r) => (
                    <tr key={r.item.id}>
                      <td>
                        {r.item.name} <span className="muted small">{r.item.sku}</span>
                      </td>
                      <td>
                        <span className={`pill ${r.status === 'dead' ? 'bad' : 'warn'}`}>
                          {r.status === 'dead' ? 'Dead' : 'Slow'}
                        </span>
                      </td>
                      <td className="num">{r.daysIdle}</td>
                      <td>{r.lastSaleDate ? <DateText value={r.lastSaleDate} /> : 'Never sold'}</td>
                      <td>
                        <DateText value={r.oldestStockDate} />
                      </td>
                      <td className="num">{fmtDec(r.onHand)}</td>
                      {cost && <td className="num">{fmtMoney(r.value)}</td>}
                    </tr>
                  ))}
                  {slow.rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="muted">
                        No slow or dead stock.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
