'use client';
// Stock (stock.view): quantity on hand per item and store, then for one item its open batches (oldest first,
// the order FIFO uses) and its movement ledger. Valuation per store plus goods in transit needs
// reports.cost_margin; without it the API leaves cost and value out and so does this page.
import { Fragment, useCallback, useEffect, useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { useStores, type BatchRef, type ItemRef, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, fmtMoney, useAction } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

interface OnHand {
  item: ItemRef;
  store: Named;
  qty: string;
  minQty: string | null;
  belowMin: boolean;
  value?: string;
}
interface Movement {
  id: string;
  date: string;
  type: string;
  qtyDelta: string;
  unitCost?: string;
  doc: { type: string; id: string; number: string | null };
  batch: { id: string; batchNo: string };
  store: Named;
}
interface Valuation {
  stores: { store: Named; value: string }[];
  onHand: string;
  inTransit: string;
  total: string;
}

// Where each document type opens (stock_movement.doc_type -> screen). Sales come in Phase 4.
const DOC_PATH: Record<string, string> = {
  purchase: '/purchases',
  transfer: '/transfers',
  adjustment: '/adjustments',
  purchase_return: '/purchase-returns',
};
const TYPE_LABEL = (): Record<string, string> => ({
  purchase_in: t('common.purchase'),
  sale_out: t('common.sale'),
  transfer_out: t('stock.list.transferOut'),
  transfer_in: t('stock.list.transferIn'),
  adjustment_in: t('stock.list.adjustment'),
  adjustment_out: t('stock.list.adjustment2'),
  opening: t('stock.list.openingStock'),
  purchase_return_out: t('stock.list.returnToVendor'),
  sales_return_in: t('stock.list.customerReturn'),
});

export default function StockPage() {
  const { can } = useSession();
  const allowed = can('stock.view');
  const showValue = can('reports.cost_margin');
  const act = useAction();
  const { setError } = act;
  const stores = useStores(allowed);
  const [rows, setRows] = useState<OnHand[]>([]);
  const [storeId, setStoreId] = useState('');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [zero, setZero] = useState(false);
  const [open, setOpen] = useState<{ item: ItemRef; storeId: string } | null>(null);
  const [valuation, setValuation] = useState<Valuation | null>(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: '1000' });
    if (storeId) p.set('storeId', storeId);
    if (search) p.set('q', search);
    if (zero) p.set('includeZero', 'true');
    setRows((await api<{ rows: OnHand[] }>(`/api/stock/on-hand?${p}`)).rows);
  }, [storeId, search, zero]);

  useEffect(() => {
    if (allowed) load().catch((e) => setError(errorText(e)));
  }, [allowed, load, setError]);

  useEffect(() => {
    if (showValue)
      api<Valuation>('/api/stock/valuation')
        .then(setValuation)
        .catch((e) => setError(errorText(e)));
  }, [showValue, setError]);

  if (!allowed) return <NoAccess />;
  return (
    <>
      <div className="head">
        <h1>{t('common.stock')}</h1>
        <div className="row">
          {can('stock.adjust') && (
            <a className="btn" href="/adjustments/new">
              {t('stock.list.adjustStock')}
            </a>
          )}
          {can('transfers.create') && (
            <a className="btn" href="/transfers/new">
              {t('stock.list.transfer')}
            </a>
          )}
        </div>
      </div>
      <Alerts error={act.error || stores.error} notice={act.notice} />

      {valuation && (
        <div className="card stack">
          <h2 className="h">{t('stock.list.stockValueCostEtb')}</h2>
          <div className="row">
            {valuation.stores.map((s) => (
              <div key={s.store.id} style={{ minWidth: 150 }}>
                <div className="muted">{s.store.name}</div>
                <b>{fmtMoney(s.value)}</b>
              </div>
            ))}
            <div style={{ minWidth: 150 }}>
              <div className="muted">{t('stock.list.inTransit')}</div>
              <b>{fmtMoney(valuation.inTransit)}</b>
            </div>
            <div style={{ minWidth: 150 }}>
              <div className="muted">{t('common.total')}</div>
              <b>{fmtMoney(valuation.total)}</b>
            </div>
          </div>
        </div>
      )}

      <div className="card stack">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <select
            className="in"
            style={{ width: 200 }}
            aria-label={t('common.store')}
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
          >
            <option value="">{t('stock.list.allStores')}</option>
            {stores.rows.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <input
            className="in grow"
            placeholder={t('stock.list.searchByItemNameOr')}
            aria-label={t('stock.list.searchStock')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="btn">{t('common.search')}</button>
          <label className="check">
            <input type="checkbox" checked={zero} onChange={(e) => setZero(e.target.checked)} />
            {t('stock.list.showItemsWithNoStock')}
          </label>
        </form>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('common.item')}</th>
                <th>{t('common.store')}</th>
                <th className="num">{t('common.onHand')}</th>
                <th className="num">{t('stock.list.reorderAt')}</th>
                {showValue && <th className="num">{t('common.valueEtb')}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const isOpen = open?.item.id === r.item.id && open.storeId === r.store.id;
                return (
                  <Fragment key={`${r.item.id}-${r.store.id}`}>
                    <tr>
                      <td>
                        <button
                          type="button"
                          className="link"
                          style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer' }}
                          onClick={() => setOpen(isOpen ? null : { item: r.item, storeId: r.store.id })}
                        >
                          {r.item.sku} — {r.item.name}
                        </button>
                      </td>
                      <td>{r.store.name}</td>
                      <td className="num">
                        {r.qty} {r.belowMin && <span className="pill warn">{t('stock.list.low')}</span>}
                      </td>
                      <td className="num">{r.minQty ?? '—'}</td>
                      {showValue && <td className="num">{fmtMoney(r.value)}</td>}
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={showValue ? 5 : 4} style={{ background: '#fafbfc' }}>
                          <ItemDetail itemId={r.item.id} storeId={r.store.id} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={showValue ? 5 : 4} className="muted">
                    {t('stock.list.noStockYetPostA')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/** Open batches and the last movements of one item in one store. */
function ItemDetail({ itemId, storeId }: { itemId: string; storeId: string }) {
  const [batches, setBatches] = useState<BatchRef[] | null>(null);
  const [moves, setMoves] = useState<Movement[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([
      api<{ batches: BatchRef[] }>(`/api/stock/batches?itemId=${itemId}&storeId=${storeId}`),
      api<{ movements: Movement[] }>(`/api/stock/movements?itemId=${itemId}&storeId=${storeId}&limit=50`),
    ])
      .then(([b, m]) => {
        setBatches(b.batches);
        setMoves(m.movements);
      })
      .catch((e) => setError(errorText(e)));
  }, [itemId, storeId]);
  if (error) return <div className="error">{error}</div>;
  if (!batches || !moves) return <span className="muted">{t('common.loading')}</span>;
  const cost = moves.some((m) => m.unitCost !== undefined) || batches.some((b) => b.unitCost !== undefined);
  return (
    <div className="stack">
      <h3 className="h">{t('stock.list.openBatchesOldestFirstSales')}</h3>
      <table className="tbl">
        <thead>
          <tr>
            <th>{t('common.batch')}</th>
            <th>{t('common.received')}</th>
            <th className="num">{t('stock.list.left')}</th>
            {cost && <th className="num">{t('common.costEachEtb')}</th>}
          </tr>
        </thead>
        <tbody>
          {batches.map((b) => (
            <tr key={b.id}>
              <td>{b.batchNo}</td>
              <td>
                <DateText value={b.receivedDate} />
              </td>
              <td className="num">{b.qtyOnHand}</td>
              {cost && <td className="num">{b.unitCost}</td>}
            </tr>
          ))}
          {batches.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                {t('stock.list.noOpenBatches')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <h3 className="h">{t('stock.list.movementsLatest50')}</h3>
      <table className="tbl">
        <thead>
          <tr>
            <th>{t('common.date')}</th>
            <th>{t('stock.list.what')}</th>
            <th>{t('common.document')}</th>
            <th>{t('common.batch')}</th>
            <th className="num">{t('common.quantity')}</th>
            {cost && <th className="num">{t('common.costEachEtb')}</th>}
          </tr>
        </thead>
        <tbody>
          {moves.map((m) => (
            <tr key={m.id}>
              <td>
                <DateText value={m.date} />
              </td>
              <td>{TYPE_LABEL()[m.type] ?? m.type}</td>
              <td>
                {DOC_PATH[m.doc.type] ? (
                  <a className="link" href={`${DOC_PATH[m.doc.type]}/${m.doc.id}`}>
                    {m.doc.number ?? '—'}
                  </a>
                ) : (
                  (m.doc.number ?? '—')
                )}
              </td>
              <td>{m.batch.batchNo}</td>
              <td className="num">{m.qtyDelta}</td>
              {cost && <td className="num">{m.unitCost}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
