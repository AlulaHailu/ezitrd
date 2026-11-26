'use client';
// One transfer between stores. Draft -> "Dispatch" (stock leaves the source store, oldest batches first) ->
// in transit -> "Receive" in the destination store (same batch age, cost plus any extra cost, D-97).
// A draft or an in-transit transfer can be cancelled; in transit, the stock goes back to the source store.
import { use, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import {
  DocHead,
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
import { Alerts, Field, fmtMoney, useAction } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';
import { useConfirm } from '@/lib/confirm';

interface Transfer {
  id: string;
  number: string | null;
  status: string;
  fromStore: Named;
  toStore: Named;
  transferDate: string;
  receivedDate: string | null;
  extraCost?: string;
  extraCostNote: string | null;
  note: string | null;
  lines: {
    id: string;
    item: ItemRef;
    qty: string;
    batches: {
      batchId: string;
      batchNo: string;
      qty: string;
      sourceUnitCost?: string;
      transferUnitCost?: string;
    }[];
  }[];
}
interface Line {
  itemId: string;
  qty: string;
  current?: ItemRef;
}

export default function TransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const create = can('transfers.create');
  const { doc, setDoc, loadError } = useDoc<Transfer>(
    isNew ? null : `/api/transfers/${id}`,
    (b) => (b as { transfer: Transfer }).transfer,
  );
  if (!can('transfers.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!isNew && !doc) return <div className="muted">Loading…</div>;
  if (isNew && !create) return <NoAccess />;
  return create && (isNew || doc!.status === 'draft') ? (
    <TransferForm key={doc?.id ?? 'new'} transfer={doc} onSaved={setDoc} />
  ) : (
    <TransferView t={doc!} onChanged={setDoc} />
  );
}

function TransferForm({ transfer, onSaved }: { transfer: Transfer | null; onSaved(t: Transfer): void }) {
  const ask = useConfirm();
  const { can } = useSession();
  const act = useDocFlow<Transfer>('/transfers', transfer, onSaved);
  const stores = useStores();
  const { items, error: itemsError } = useItems();
  const [fromId, setFromId] = useState(transfer?.fromStore.id ?? '');
  const [toId, setToId] = useState(transfer?.toStore.id ?? '');
  const [date, setDate] = useState(transfer?.transferDate ?? today());
  const [extraCost, setExtraCost] = useState(transfer?.extraCost ?? '');
  const [extraNote, setExtraNote] = useState(transfer?.extraCostNote ?? '');
  const [note, setNote] = useState(transfer?.note ?? '');
  const [lines, setLines] = useState<Line[]>(
    transfer?.lines.map((l) => ({ itemId: l.item.id, qty: l.qty, current: l.item })) ?? [
      { itemId: '', qty: '' },
    ],
  );
  // On hand in the source store, as a hint next to each line (needs stock.view).
  const [onHand, setOnHand] = useState<Map<string, string>>(new Map());
  const showStock = can('stock.view');
  useEffect(() => {
    if (!fromId || !showStock) return setOnHand(new Map());
    api<{ rows: { item: { id: string }; qty: string }[] }>(`/api/stock/on-hand?storeId=${fromId}&limit=1000`)
      .then((b) => setOnHand(new Map(b.rows.map((r) => [r.item.id, r.qty]))))
      .catch(() => setOnHand(new Map()));
  }, [fromId, showStock]);

  const body = () => ({
    fromStoreId: fromId,
    toStoreId: toId,
    transferDate: date,
    ...(extraCost.trim() ? { extraCost: extraCost.trim() } : {}),
    extraCostNote: extraNote,
    note,
    lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim() })),
  });

  const saveDraft = async () =>
    transfer
      ? (
          await api<{ transfer: Transfer }>(`/api/transfers/${transfer.id}`, {
            method: 'PATCH',
            body: body(),
          })
        ).transfer
      : (await api<{ transfer: Transfer }>('/api/transfers', { method: 'POST', body: body() })).transfer;
  const step = (action: string, payload?: unknown) => async (d: Transfer) =>
    (await api<{ transfer: Transfer }>(`/api/transfers/${d.id}/${action}`, { method: 'POST', body: payload }))
      .transfer;

  function submit(e: FormEvent) {
    e.preventDefault();
    void act.run(saveDraft, null, 'Draft saved.');
  }

  const dispatch = () => act.run(saveDraft, step('dispatch'), 'Dispatched. The goods are in transit.');

  async function cancel() {
    if (
      !transfer ||
      !(await ask({
        title: 'Cancel this draft transfer?',
        confirmLabel: 'Cancel transfer',
        cancelLabel: 'Keep it',
        danger: true,
      }))
    )
      return;
    void act.run(null, step('cancel'), 'Transfer cancelled.');
  }

  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/transfers"
        backLabel="Transfers"
        title={transfer ? `Transfer ${docNo(transfer.number)}` : 'New transfer'}
        status={transfer?.status}
      />
      <Alerts error={act.error || stores.error || itemsError} notice={act.notice} />
      <div className="card stack">
        <div className="row">
          <Field label="From store">
            <select className="in" required value={fromId} onChange={(e) => setFromId(e.target.value)}>
              <option value="">Choose store…</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="To store">
            <select className="in" required value={toId} onChange={(e) => setToId(e.target.value)}>
              <option value="">Choose store…</option>
              {stores.rows
                .filter((s) => s.id !== fromId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Date sent" grow={false} width={160}>
            <DateInput label="Date sent" required value={date} onChange={setDate} />
          </Field>
        </div>
        <div className="row">
          <Field label="Transport cost (ETB, optional)" grow={false} width={220}>
            <input
              className="in"
              inputMode="decimal"
              value={extraCost}
              onChange={(e) => setExtraCost(e.target.value)}
            />
          </Field>
          <Field label="About the transport cost">
            <input className="in" value={extraNote} onChange={(e) => setExtraNote(e.target.value)} />
          </Field>
        </div>
      </div>
      <div className="card stack">
        <h2 className="h">Items to move</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Item</th>
                {showStock && <th className="num">On hand in source</th>}
                <th className="num">Quantity</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td style={{ minWidth: 260 }}>
                    <ItemSelect
                      items={items}
                      value={l.itemId}
                      current={l.current}
                      label={`Item, line ${i + 1}`}
                      onChange={(itemId) => setLines(setAt(lines, i, { itemId }))}
                    />
                  </td>
                  {showStock && <td className="num">{l.itemId ? (onHand.get(l.itemId) ?? '0.000') : '—'}</td>}
                  <td>
                    <input
                      className="in"
                      aria-label={`Quantity, line ${i + 1}`}
                      inputMode="decimal"
                      required
                      value={l.qty}
                      onChange={(e) => setLines(setAt(lines, i, { qty: e.target.value }))}
                    />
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
          <button
            type="button"
            className="btn small"
            onClick={() => setLines([...lines, { itemId: '', qty: '' }])}
          >
            Add line
          </button>
        </div>
        <Field label="Note">
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="row">
        <button type="button" className="btn primary" disabled={act.busy} onClick={() => void dispatch()}>
          Dispatch
        </button>
        <button className="btn" disabled={act.busy}>
          Save draft
        </button>
        {transfer && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void cancel()}>
            Cancel transfer
          </button>
        )}
      </div>
    </form>
  );
}

function TransferView({ t, onChanged }: { t: Transfer; onChanged(t: Transfer): void }) {
  const ask = useConfirm();
  const { can } = useSession();
  const act = useAction();
  const [receivedDate, setReceivedDate] = useState(today());
  const inTransit = t.status === 'in_transit';
  const cost = t.lines.some((l) => l.batches.some((b) => b.sourceUnitCost !== undefined));

  async function receive(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      onChanged(
        (
          await api<{ transfer: Transfer }>(`/api/transfers/${t.id}/receive`, {
            method: 'POST',
            body: { receivedDate },
          })
        ).transfer,
      );
    }, `Received in ${t.toStore.name}.`);
  }

  async function cancel() {
    if (
      !(await ask({
        title: 'Cancel this transfer?',
        message: `The goods go back to ${t.fromStore.name}.`,
        confirmLabel: 'Cancel transfer',
        cancelLabel: 'Keep it',
        danger: true,
      }))
    )
      return;
    await act.run(async () => {
      onChanged(
        (await api<{ transfer: Transfer }>(`/api/transfers/${t.id}/cancel`, { method: 'POST' })).transfer,
      );
    }, 'Transfer cancelled. The goods are back in the source store.');
  }

  return (
    <div className="stack">
      <DocHead
        quiet={act.busy}
        back="/transfers"
        backLabel="Transfers"
        title={`Transfer ${docNo(t.number)}`}
        status={t.status}
      >
        {inTransit && can('transfers.create') && (
          <button className="btn" disabled={act.busy} onClick={() => void cancel()}>
            Cancel transfer
          </button>
        )}
      </DocHead>
      <Alerts error={act.error} notice={act.notice} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {t.fromStore.name} → {t.toStore.name} · sent <DateText value={t.transferDate} />
          {t.receivedDate && (
            <>
              {' '}
              · received <DateText value={t.receivedDate} />
            </>
          )}
          {t.extraCost !== undefined && ` · transport cost ETB ${fmtMoney(t.extraCost)}`}
          {t.extraCostNote && ` (${t.extraCostNote})`}
        </p>
        {t.note && <p className="muted">{t.note}</p>}
      </div>
      {inTransit && can('transfers.receive') && (
        <form className="card row" style={{ alignItems: 'flex-end' }} onSubmit={receive}>
          <Field label="Date received" grow={false} width={170}>
            <DateInput label="Date received" required value={receivedDate} onChange={setReceivedDate} />
          </Field>
          <button className="btn primary" disabled={act.busy}>
            Receive in {t.toStore.name}
          </button>
        </form>
      )}
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Quantity</th>
              <th>From batches</th>
              {cost && <th className="num">Cost each (ETB)</th>}
              {cost && <th className="num">With transport (ETB)</th>}
            </tr>
          </thead>
          <tbody>
            {t.lines.map((l) =>
              (l.batches.length ? l.batches : [null]).map((b, i) => (
                <tr key={`${l.id}-${i}`}>
                  <td>{i === 0 ? `${l.item.sku} — ${l.item.name}` : ''}</td>
                  <td className="num">{i === 0 ? l.qty : ''}</td>
                  <td>{b ? `${b.batchNo} (${b.qty})` : '—'}</td>
                  {cost && <td className="num">{b?.sourceUnitCost ?? '—'}</td>}
                  {cost && <td className="num">{b?.transferUnitCost ?? '—'}</td>}
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
