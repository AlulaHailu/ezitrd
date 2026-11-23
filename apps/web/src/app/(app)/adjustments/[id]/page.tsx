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
  if (!isNew && !doc) return <div className="muted">Loading…</div>;
  if (isNew && !adjust) return <NoAccess />;
  return adjust && (isNew || doc!.status === 'draft') ? (
    <AdjustmentForm key={doc?.id ?? 'new'} adj={doc} onSaved={setDoc} />
  ) : (
    <AdjustmentView a={doc!} onChanged={setDoc} />
  );
}

const blank = (): Line => ({ itemId: '', qtyDelta: '', unitCost: '', batchId: '' });

function AdjustmentForm({ adj, onSaved }: { adj: Adjustment | null; onSaved(a: Adjustment): void }) {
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
    void act.run(saveDraft, null, 'Draft saved.');
  }

  const post = () => act.run(saveDraft, step('post'), 'Adjustment posted. Stock is updated.');

  function discard() {
    if (!adj || !confirm('Discard this draft? It will be kept as cancelled, without a number.')) return;
    void act.run(null, step('discard'), 'Draft discarded.');
  }

  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/adjustments"
        backLabel="Stock adjustments"
        title={adj ? `Adjustment ${docNo(adj.number)}` : 'New stock adjustment'}
        status={adj?.status}
      />
      <Alerts error={act.error || stores.error || itemsError} notice={act.notice} />
      <div className="card stack">
        <div className="row">
          <Field label="Store">
            <select className="in" required value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">Choose store…</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reason" grow={false} width={180}>
            <select className="in" value={reason} onChange={(e) => setReason(e.target.value)}>
              {ADJUSTMENT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASONS[r]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date" grow={false} width={160}>
            <input
              className="in"
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {opening
            ? 'Opening stock: enter what is on the shelf today and what each unit cost you (ETB).'
            : 'Type 5 to add stock (then a cost per unit is needed) or -5 to take stock out.'}
        </p>
      </div>
      <div className="card stack">
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Quantity (+/−)</th>
                <th className="num">Cost per unit (ETB)</th>
                <th>Take from batch</th>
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
                      label={`Item, line ${i + 1}`}
                      onChange={(itemId) => setLines(setAt(lines, i, { itemId, batchId: '' }))}
                    />
                  </td>
                  <td style={{ width: 130 }}>
                    <input
                      className="in"
                      aria-label={`Quantity, line ${i + 1}`}
                      required
                      value={l.qtyDelta}
                      onChange={(e) => setLines(setAt(lines, i, { qtyDelta: e.target.value }))}
                    />
                  </td>
                  <td style={{ width: 150 }}>
                    {isIncrease(l.qtyDelta) ? (
                      <input
                        className="in"
                        aria-label={`Cost per unit, line ${i + 1}`}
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
                        label={`Batch, line ${i + 1}`}
                        emptyLabel="Oldest first (FIFO)"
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
                        Remove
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
            Add line
          </button>
        </div>
        <Field label="Note">
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="row">
        <button type="button" className="btn primary" disabled={act.busy} onClick={() => void post()}>
          Post adjustment
        </button>
        <button className="btn" disabled={act.busy}>
          Save draft
        </button>
        {adj && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void discard()}>
            Discard draft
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
        backLabel="Stock adjustments"
        title={`Adjustment ${docNo(a.number)}`}
        status={a.status}
      >
        {a.status === 'posted' && can('stock.adjust') && (
          <CancelPosted
            url={`/api/adjustments/${a.id}/cancel`}
            label="Cancel adjustment"
            explain="Every line is reversed (dated today) and the adjustment keeps its number. Added stock can only be taken back while none of it was sold, moved or returned."
            onDone={(b) => onChanged((b as { adjustment: Adjustment }).adjustment)}
          />
        )}
      </DocHead>
      <CancelledNote c={a.cancellation} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {REASONS[a.reason] ?? a.reason} · {a.store.name} · {a.adjustmentDate}
        </p>
        {a.note && <p className="muted">{a.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Quantity (+/−)</th>
              <th className="num">Cost per unit (ETB)</th>
              <th>Batch</th>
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
                    (a.status === 'posted' && l.qtyDelta.startsWith('-') ? 'Oldest first' : '—')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
