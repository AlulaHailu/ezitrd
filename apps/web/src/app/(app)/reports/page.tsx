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
import { t } from '@/lib/i18n';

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
      <h1>{t('common.reports')}</h1>
      <div className="tabs" role="tablist">
        {(
          [
            ['fast', t('reports.list.fastMovers')],
            ['abc', t('reports.list.abcClassification')],
            ['slow', t('reports.list.slowAndDeadStock')],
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
            <Field label={t('common.store')} grow={false} width={200}>
              <select
                className="in"
                value={storeId}
                onChange={(e) => setStoreId(e.target.value)}
                aria-label={t('common.store')}
              >
                <option value="">{t('reports.list.allStores')}</option>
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
              <Field label={t('common.from')} grow={false} width={200}>
                <DateInput label={t('common.from')} value={from} onChange={setFrom} />
              </Field>
              <Field label={t('common.to')} grow={false} width={200}>
                <DateInput label={t('common.to')} value={to} onChange={setTo} />
              </Field>
            </>
          ) : (
            <>
              <Field label={t('reports.list.slowAfterDaysWithoutA')} grow={false} width={240}>
                <input
                  className="in"
                  inputMode="numeric"
                  value={slowDays}
                  onChange={(e) => setSlowDays(e.target.value.replace(/\D/g, ''))}
                />
              </Field>
              <Field label={t('reports.list.deadAfterDays')} grow={false} width={180}>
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
              {t('reports.list.soldMinusReturnedOverDays', { days: fast.days })}
            </p>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t('common.item')}</th>
                    <th className="num">{t('reports.list.sold')}</th>
                    <th className="num">{t('reports.list.returned')}</th>
                    <th className="num">{t('reports.list.net')}</th>
                    <th className="num">{t('reports.list.perDay')}</th>
                    <th className="num">{t('reports.list.revenueEtb')}</th>
                    {cost && <th className="num">{t('reports.list.costEtb')}</th>}
                    {cost && <th className="num">{t('reports.list.marginEtb')}</th>}
                    <th className="num">{t('common.onHand')}</th>
                    <th className="num">{t('reports.list.daysOfCover')}</th>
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
                        {t('reports.list.noSalesInThisPeriod')}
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
              {t('reports.list.itemsRankedByRevenueA', {
                A: abc.thresholds.A,
                B: abc.thresholds.B,
                total: fmtMoney(abc.total),
                A2: abc.counts.A,
                B2: abc.counts.B,
                C: abc.counts.C,
              })}
            </p>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t('reports.list.class')}</th>
                    <th>{t('common.item')}</th>
                    <th className="num">{t('reports.list.netQuantity')}</th>
                    <th className="num">{t('reports.list.revenueEtb')}</th>
                    <th className="num">{t('reports.list.share')}</th>
                    <th className="num">{t('reports.list.cumulative')}</th>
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
                        {t('reports.list.noSalesInThisPeriod')}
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
              {t('reports.list.itemsWithStockAndNo', {
                slowDays: slow.slowDays,
                deadDays: slow.deadDays,
                slow: slow.counts.slow,
                dead: slow.counts.dead,
                v:
                  slow.totals &&
                  t('reports.list.tiedUpEtbSlowEtb', {
                    slowValue: fmtMoney(slow.totals.slowValue),
                    deadValue: fmtMoney(slow.totals.deadValue),
                  }),
              })}
            </p>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t('common.item')}</th>
                    <th></th>
                    <th className="num">{t('reports.list.daysWithoutASale')}</th>
                    <th>{t('reports.list.lastSale')}</th>
                    <th>{t('reports.list.oldestStock')}</th>
                    <th className="num">{t('common.onHand')}</th>
                    {cost && <th className="num">{t('common.valueEtb')}</th>}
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
                          {r.status === 'dead' ? t('reports.list.dead') : t('reports.list.slow')}
                        </span>
                      </td>
                      <td className="num">{r.daysIdle}</td>
                      <td>
                        {r.lastSaleDate ? <DateText value={r.lastSaleDate} /> : t('reports.list.neverSold')}
                      </td>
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
                        {t('reports.list.noSlowOrDeadStock')}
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
