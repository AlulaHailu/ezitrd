'use client';
// One stock adjustment (stock count, damage, loss, expiry, other) or opening stock. A positive quantity adds a
// new batch at the unit cost typed here (required); a negative one takes stock out, oldest batch first, or from
// the batch chosen. Posting is final: corrections are a new adjustment (batches and movements never change).
import { ADJUSTMENT_REASONS, dec } from '@ezitrd/shared';
import { use, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import {
  BatchSelect,
  CancelledNote,
  CancelPosted,
  DocHead,
  type Cancellation,
  docNo,
  ItemSelect,
  removeAt,
  setAt,
  today,
  useDoc,
  useDocFlow,
  useItems,
  useStores,
  type ItemRef,
  type Named,
} from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, Field } from '@/lib/ui';
import { REASONS } from '../reasons';
import { DateInput, DateText } from '@/lib/dates';
import { DISCARD_DRAFT, useConfirm } from '@/lib/confirm';
import { t } from '@/lib/i18n';

interface Adjustment {
  id: string;
  number: string | null;
  status: string;
  cancellation: Cancellation | null;
  store: Named;
  adjustmentDate: string;
  reason: string;
  note: string | null;
  lines: {
    id: string;
    item: ItemRef;
    qtyDelta: string;
    unitCost: string | null;
    batch: { id: string; batchNo: string } | null;
  }[];
}
interface Line {
  itemId: string;
  qtyDelta: string;
  unitCost: string;
  batchId: string;
  current?: ItemRef;
  currentBatch?: { id: string; batchNo: string } | null;
}

/** True when the typed quantity is a valid number above 0 (adds stock). */
function isIncrease(s: string): boolean {
  try {
    return dec(s.trim().replace(/^\+/, '')).gt(0);
  } catch {
    return false;
  }
}
function isDecrease(s: string): boolean {
  try {
    return dec(s.trim()).lt(0);
  } catch {
    return false;
  }
}

export default function AdjustmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const adjust = can('stock.adjust');
  const { doc, setDoc, loadError } = useDoc<Adjustment>(
    isNew ? null : `/api/adjustments/${id}`,
    (b) => (b as { adjustment: Adjustment }).adjustment,
  );
  if (!can('stock.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!isNew && !doc) return <div className="muted">{t('common.loading')}</div>;
  if (isNew && !adjust) return <NoAccess />;
  return adjust && (isNew || doc!.status === 'draft') ? (
    <AdjustmentForm key={doc?.id ?? 'new'} adj={doc} onSaved={setDoc} />
  ) : (
    <AdjustmentView a={doc!} onChanged={setDoc} />
  );
}

const blank = (): Line => ({ itemId: '', qtyDelta: '', unitCost: '', batchId: '' });

function AdjustmentForm({ adj, onSaved }: { adj: Adjustment | null; onSaved(a: Adjustment): void }) {
  const ask = useConfirm();
  const act = useDocFlow<Adjustment>('/adjustments', adj, onSaved);
  const stores = useStores();
  const { items, error: itemsError } = useItems();
  const [storeId, setStoreId] = useState(adj?.store.id ?? '');
  const [date, setDate] = useState(adj?.adjustmentDate ?? today());
  const [reason, setReason] = useState(adj?.reason ?? 'count');
  const [note, setNote] = useState(adj?.note ?? '');
  const [lines, setLines] = useState<Line[]>(
    adj?.lines.map((l) => ({
      itemId: l.item.id,
      qtyDelta: l.qtyDelta,
      unitCost: l.unitCost ?? '',
      batchId: l.batch?.id ?? '',
      current: l.item,
      currentBatch: l.batch,
    })) ?? [blank()],
  );
  const opening = reason === 'opening';

  const body = () => ({
    storeId,
    adjustmentDate: date,
    reason,
    note,
    lines: lines.map((l) => ({
      itemId: l.itemId,
      qtyDelta: l.qtyDelta.trim(),
      unitCost: isIncrease(l.qtyDelta) ? l.unitCost.trim() || null : null,
      batchId: isDecrease(l.qtyDelta) ? l.batchId || null : null,
    })),
  });

  const saveDraft = async () =>
    adj
      ? (
          await api<{ adjustment: Adjustment }>(`/api/adjustments/${adj.id}`, {
            method: 'PATCH',
            body: body(),
          })
        ).adjustment
      : (await api<{ adjustment: Adjustment }>('/api/adjustments', { method: 'POST', body: body() }))
          .adjustment;
  const step = (action: string, payload?: unknown) => async (d: Adjustment) =>
    (
      await api<{ adjustment: Adjustment }>(`/api/adjustments/${d.id}/${action}`, {
        method: 'POST',
        body: payload,
      })
    ).adjustment;

  function submit(e: FormEvent) {
    e.preventDefault();
    void act.run(saveDraft, null, t('common.draftSaved'));
  }

  const post = () => act.run(saveDraft, step('post'), t('adjustments.doc.adjustmentPostedStockIsUpdated'));

  async function discard() {
    if (!adj || !(await ask(DISCARD_DRAFT()))) return;
    void act.run(null, step('discard'), t('common.draftDiscarded'));
  }

  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/adjustments"
        backLabel={t('adjustments.doc.stockAdjustments')}
        title={
          adj
            ? t('adjustments.doc.adjustment', { number: docNo(adj.number) })
            : t('adjustments.doc.newStockAdjustment')
        }
        status={adj?.status}
      />
      <Alerts error={act.error || stores.error || itemsError} notice={act.notice} />
      <div className="card stack">
        <div className="row">
          <Field label={t('common.store')}>
            <select className="in" required value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">{t('common.chooseStore')}</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('adjustments.doc.reason')} grow={false} width={180}>
            <select className="in" value={reason} onChange={(e) => setReason(e.target.value)}>
              {ADJUSTMENT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASONS[r]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('common.date')} grow={false} width={160}>
            <DateInput label={t('common.date')} required value={date} onChange={setDate} />
          </Field>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {opening ? t('adjustments.doc.openingStockEnterWhatIs') : t('adjustments.doc.type5ToAddStock')}
        </p>
      </div>
      <div className="card stack">
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('common.item')}</th>
                <th className="num">{t('adjustments.doc.quantity')}</th>
                <th className="num">{t('adjustments.doc.costPerUnitEtb')}</th>
                <th>{t('adjustments.doc.takeFromBatch')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td style={{ minWidth: 240 }}>
                    <ItemSelect
                      items={items}
                      value={l.itemId}
                      current={l.current}
                      label={t('common.itemLine', { v: i + 1 })}
                      onChange={(itemId) => setLines(setAt(lines, i, { itemId, batchId: '' }))}
                    />
                  </td>
                  <td style={{ width: 130 }}>
                    {/* A number, but signed (-5 takes stock out): no number keypad, which has no minus key on
                        iPhones. data-number lays it out as a number field on phones (D-155). */}
                    <input
                      className="in"
                      data-number=""
                      aria-label={t('common.quantityLine', { v: i + 1 })}
                      required
                      value={l.qtyDelta}
                      onChange={(e) => setLines(setAt(lines, i, { qtyDelta: e.target.value }))}
                    />
                  </td>
                  <td style={{ width: 150 }}>
                    {isIncrease(l.qtyDelta) ? (
                      <input
                        className="in"
                        aria-label={t('adjustments.doc.costPerUnitLine', { v: i + 1 })}
                        inputMode="decimal"
                        required
                        value={l.unitCost}
                        onChange={(e) => setLines(setAt(lines, i, { unitCost: e.target.value }))}
                      />
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td style={{ minWidth: 220 }}>
                    {isDecrease(l.qtyDelta) ? (
                      <BatchSelect
                        itemId={l.itemId}
                        storeId={storeId}
                        value={l.batchId}
                        current={l.currentBatch}
                        label={t('adjustments.doc.batchLine', { v: i + 1 })}
                        emptyLabel={t('adjustments.doc.oldestFirstFifo')}
                        onChange={(batchId) => setLines(setAt(lines, i, { batchId }))}
                      />
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    {lines.length > 1 && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => setLines(removeAt(lines, i))}
                      >
                        {t('common.remove')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <button type="button" className="btn small" onClick={() => setLines([...lines, blank()])}>
            {t('common.addLine')}
          </button>
        </div>
        <Field label={t('common.note')}>
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="row">
        <button type="button" className="btn primary" disabled={act.busy} onClick={() => void post()}>
          {t('adjustments.doc.postAdjustment')}
        </button>
        <button className="btn" disabled={act.busy}>
          {t('common.saveDraft')}
        </button>
        {adj && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void discard()}>
            {t('common.discardDraft')}
          </button>
        )}
      </div>
    </form>
  );
}

function AdjustmentView({ a, onChanged }: { a: Adjustment; onChanged(a: Adjustment): void }) {
  const { can } = useSession();
  return (
    <div className="stack">
      <DocHead
        back="/adjustments"
        backLabel={t('adjustments.doc.stockAdjustments')}
        title={t('adjustments.doc.adjustment', { number: docNo(a.number) })}
        status={a.status}
      >
        {a.status === 'posted' && can('stock.adjust') && (
          <CancelPosted
            url={`/api/adjustments/${a.id}/cancel`}
            label={t('adjustments.doc.cancelAdjustment')}
            explain={t('adjustments.doc.everyLineIsReversedDated')}
            onDone={(b) => onChanged((b as { adjustment: Adjustment }).adjustment)}
          />
        )}
      </DocHead>
      <CancelledNote c={a.cancellation} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {REASONS[a.reason] ?? a.reason} · {a.store.name} · <DateText value={a.adjustmentDate} />
        </p>
        {a.note && <p className="muted">{a.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('common.item')}</th>
              <th className="num">{t('adjustments.doc.quantity')}</th>
              <th className="num">{t('adjustments.doc.costPerUnitEtb')}</th>
              <th>{t('common.batch')}</th>
            </tr>
          </thead>
          <tbody>
            {a.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td className="num">{l.qtyDelta}</td>
                <td className="num">{l.unitCost ?? '—'}</td>
                <td>
                  {l.batch?.batchNo ??
                    (a.status === 'posted' && l.qtyDelta.startsWith('-')
                      ? t('adjustments.doc.oldestFirst')
                      : '—')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
