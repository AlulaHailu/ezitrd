'use client';
// Shared pieces for the Phase 3 document screens (purchase orders, purchases, transfers, adjustments, returns):
// reference lists for pickers, the status pill, a generic document list page and ETB previews.
// Previews in the browser are for reading only; the server recomputes every amount when it saves or posts.
import { dec, money, type Dec } from '@ezitrd/shared';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from './api';
import { Alerts, errorText, Field, useAction } from './ui';
import { DateText, fmtDate, useCalendar } from './dates';
import { t } from './i18n';

export interface Named {
  id: string;
  name: string;
}
export interface ItemRef {
  id: string;
  sku: string;
  name: string;
  baseUomCode?: string;
}
export interface VendorRef extends Named {
  defaultCurrency: string;
  isActive: boolean;
}

/** Today in the browser's own time zone, as 'YYYY-MM-DD'. */
export function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Loads a list once. `enabled` false = do not call (the user may not have the permission). */
function useList<T>(url: string, pick: (body: unknown) => T[], enabled = true) {
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    api(url)
      .then((b) => setRows(pick(b)))
      .catch((e) => setError(errorText(e)));
  }, [url, enabled]);
  return { rows, error };
}

export const useStores = (enabled = true) =>
  useList<Named & { isActive: boolean }>(
    '/api/stores',
    (b) => (b as { stores: (Named & { isActive: boolean })[] }).stores.filter((s) => s.isActive),
    enabled,
  );

export const useVendors = (enabled = true) =>
  useList<VendorRef>('/api/vendors?limit=500', (b) => (b as { vendors: VendorRef[] }).vendors, enabled);

/** All active items for the item pickers, 500 per page, at most 5,000 (ESTIMATED to be enough for R1 tenants). */
export function useItems(enabled = true) {
  const [items, setItems] = useState<ItemRef[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    (async () => {
      const all: ItemRef[] = [];
      for (let offset = 0; offset < 5000; offset += 500) {
        const b = await api<{ items: ItemRef[]; total: number }>(`/api/items?limit=500&offset=${offset}`);
        all.push(...b.items);
        if (all.length >= b.total || b.items.length === 0) break;
      }
      if (!stop) setItems(all);
    })().catch((e) => setError(errorText(e)));
    return () => {
      stop = true;
    };
  }, [enabled]);
  return { items, error };
}

/** One select for an item. A saved line may point to an item that is no longer in the active list: keep it. */
export function ItemSelect({
  items,
  value,
  current,
  onChange,
  label = t('common.item'),
}: {
  items: ItemRef[];
  value: string;
  current?: ItemRef;
  onChange(id: string): void;
  label?: string;
}) {
  const list = current && !items.some((i) => i.id === current.id) ? [current, ...items] : items;
  return (
    <select
      className="in"
      aria-label={label}
      value={value}
      required
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{t('docs.chooseItem')}</option>
      {list.map((i) => (
        <option key={i.id} value={i.id}>
          {i.sku} — {i.name}
        </option>
      ))}
    </select>
  );
}

const STATUS = (): Record<string, { label: string; cls: string }> => ({
  draft: { label: t('docs.draft'), cls: 'mute' },
  sent: { label: t('docs.sent'), cls: 'info' },
  partially_received: { label: t('docs.partlyReceived'), cls: 'warn' },
  received: { label: t('common.received'), cls: 'ok' },
  closed: { label: t('docs.closed'), cls: 'mute' },
  cancelled: { label: t('docs.cancelled'), cls: 'bad' },
  posted: { label: t('docs.posted'), cls: 'ok' },
  in_transit: { label: t('docs.inTransit'), cls: 'warn' },
  unpaid: { label: t('docs.unpaid'), cls: 'bad' },
  partial: { label: t('docs.partlyPaid'), cls: 'warn' },
  paid: { label: t('common.paid'), cls: 'ok' },
  void: { label: t('docs.void'), cls: 'bad' },
});

export function StatusPill({ status }: { status: string }) {
  const s = STATUS()[status] ?? { label: status, cls: 'mute' };
  return <span className={`pill ${s.cls}`}>{s.label}</span>;
}

/** Discarded drafts never get a number (migration 0012); open drafts may not have one yet. */
export const docNo = (number: string | null) => number ?? t('docs.draft');

/** qty x price x rate, rounded to money, or '' while an input is not a number yet. */
export function preview(...parts: string[]): string {
  try {
    return money(parts.reduce((s: Dec, p) => s.times(dec(p.trim())), dec('1')));
  } catch {
    return '';
  }
}

/** Sum of money strings; blanks and bad input count as 0. */
export function sum(values: string[]): string {
  return money(
    values.reduce((s: Dec, v) => {
      try {
        return s.plus(dec(v.trim()));
      } catch {
        return s;
      }
    }, dec('0')),
  );
}

export interface Column<T> {
  label: string;
  num?: boolean;
  render(row: T): ReactNode;
}

/**
 * A document list: search (number or party), a status filter and a table whose first column links to the
 * document. Used by every Phase 3 list page.
 */
export function DocListPage<T extends { id: string }>({
  title,
  permission,
  createPermission,
  base,
  api: url,
  pick,
  statuses,
  columns,
  newLabel,
  searchHint = t('docs.searchByNumberOrVendor'),
}: {
  title: string;
  permission: boolean;
  createPermission: boolean;
  base: string;
  api: string;
  pick(body: unknown): T[];
  statuses: string[];
  columns: Column<T>[];
  newLabel: string;
  searchHint?: string;
}) {
  const act = useAction();
  const { setError } = act;
  const [rows, setRows] = useState<T[]>([]);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: '200' });
    if (search) p.set('q', search);
    if (status) p.set('status', status);
    setRows(pick(await api(`${url}?${p}`)));
  }, [url, search, status]);

  useEffect(() => {
    if (permission) load().catch((e) => setError(errorText(e)));
  }, [permission, load, setError]);

  if (!permission) return <NoAccess />;
  return (
    <>
      <div className="head">
        <h1>{title}</h1>
        {createPermission && (
          <a className="btn primary" href={`${base}/new`}>
            {newLabel}
          </a>
        )}
      </div>
      <Alerts error={act.error} notice={act.notice} />
      <div className="card stack">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <input
            className="in grow"
            placeholder={searchHint}
            aria-label={t('docs.search', { title: title.toLowerCase() })}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="btn">{t('common.search')}</button>
          <select
            className="in"
            style={{ width: 180 }}
            aria-label={t('common.status')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">{t('docs.allStatuses')}</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {STATUS()[s]?.label ?? s}
              </option>
            ))}
          </select>
        </form>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('docs.number')}</th>
                <th>{t('common.status')}</th>
                {columns.map((c) => (
                  <th key={c.label} className={c.num ? 'num' : ''}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const row = r as T & { number: string | null; status: string };
                return (
                  <tr key={r.id}>
                    <td>
                      <a className="link" href={`${base}/${r.id}`}>
                        {docNo(row.number)}
                      </a>
                    </td>
                    <td>
                      <StatusPill status={row.status} />
                    </td>
                    {columns.map((c) => (
                      <td key={c.label} className={c.num ? 'num' : ''}>
                        {c.render(r)}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={columns.length + 2} className="muted">
                    {t('docs.nothingHereYet')}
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

/** Loads one document by id ('new' = nothing to load). */
export function useDoc<T>(url: string | null, pick: (body: unknown) => T) {
  const [doc, setDoc] = useState<T | null>(null);
  const [loadError, setLoadError] = useState('');
  const reload = useCallback(async () => {
    if (!url) return;
    try {
      setDoc(pick(await api(url)));
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [url]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { doc, setDoc, reload, loadError };
}

/** Header of a document page: back link, title, status. */
export function DocHead({
  back,
  backLabel,
  title,
  status,
  children,
  quiet = false,
}: {
  back: string;
  backLabel: string;
  title: string;
  status?: string;
  children?: ReactNode;
  /** true while an action runs (hides a message carried over from the previous screen) */
  quiet?: boolean;
}) {
  return (
    <>
      <div className="crumbs">
        <a className="link" href={back}>
          ← {backLabel}
        </a>
      </div>
      <div className="head">
        <h1>
          {title} {status && <StatusPill status={status} />}
        </h1>
        <div className="row">{children}</div>
      </div>
      <Flash quiet={quiet} />
    </>
  );
}

/** Replace one element of an array (for line editors). */
export function setAt<T>(list: T[], i: number, patch: Partial<T>): T[] {
  return list.map((x, j) => (j === i ? { ...x, ...patch } : x));
}
export const removeAt = <T,>(list: T[], i: number): T[] => list.filter((_, j) => j !== i);

export interface BatchRef {
  id: string;
  batchNo: string;
  receivedDate: string;
  qtyOnHand: string;
  unitCost?: string;
}

/** Open batches of one item in one store (oldest first), for "take from this batch". */
export function BatchSelect({
  itemId,
  storeId,
  value,
  current,
  onChange,
  emptyLabel,
  label,
  required = false,
}: {
  itemId: string;
  storeId: string;
  value: string;
  current?: { id: string; batchNo: string } | null;
  onChange(id: string): void;
  emptyLabel: string;
  label: string;
  required?: boolean;
}) {
  const cal = useCalendar();
  const [batches, setBatches] = useState<BatchRef[]>([]);
  useEffect(() => {
    if (!itemId || !storeId) return setBatches([]);
    api<{ batches: BatchRef[] }>(`/api/stock/batches?itemId=${itemId}&storeId=${storeId}`)
      .then((b) => setBatches(b.batches))
      .catch(() => setBatches([]));
  }, [itemId, storeId]);
  const missing = current && !batches.some((b) => b.id === current.id);
  return (
    <select
      className="in"
      aria-label={label}
      value={value}
      required={required}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{emptyLabel}</option>
      {missing && <option value={current.id}>{current.batchNo}</option>}
      {batches.map((b) => (
        <option key={b.id} value={b.id}>
          {t('docs.left', {
            batchNo: b.batchNo,
            receivedDate: fmtDate(b.receivedDate, cal),
            qtyOnHand: b.qtyOnHand,
          })}
          {b.unitCost ? t('docs.etbUnitCost', { unitCost: b.unitCost }) : ''}
        </option>
      ))}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Save -> post -> show the result. A new document gets its URL only at the very end (so the page that loads
// there already sees the final state), and the message survives the switch from the form to the read-only view.
// ---------------------------------------------------------------------------
let pending: { kind: 'notice' | 'error'; msg: string } | null = null;

/** `quiet` turns true when the next action starts; from then on the carried-over message is gone for good. */
function Flash({ quiet }: { quiet: boolean }) {
  const [f, setF] = useState(() => pending);
  useEffect(() => {
    pending = null;
  }, []);
  useEffect(() => {
    if (quiet) setF(null);
  }, [quiet]);
  if (!f) return null;
  return f.kind === 'error' ? (
    <div className="error" role="alert">
      {f.msg}
    </div>
  ) : (
    <div className="notice" role="status">
      {f.msg}
    </div>
  );
}

/** Show a message on the next document screen (after a navigation or a switch from form to view). */
export function carryMessage(kind: 'notice' | 'error', msg: string): void {
  pending = { kind, msg };
}

export function useDocFlow<T extends { id: string; status: string }>(
  base: string,
  existing: T | null,
  onSaved: (d: T) => void,
  editable: (d: T) => boolean = (d) => d.status === 'draft',
) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  /** `save` stores the draft (null = nothing to save); `step` then posts / sends / discards it. */
  async function run(save: (() => Promise<T>) | null, step: ((d: T) => Promise<T>) | null, success: string) {
    setBusy(true);
    setError('');
    setNotice('');
    let doc: T | null = existing;
    let msg = success;
    let kind: 'notice' | 'error' = 'notice';
    try {
      if (save) doc = await save();
      if (step && doc) doc = await step(doc);
    } catch (e) {
      msg = errorText(e);
      kind = 'error';
    }
    setBusy(false);
    if (!doc) return setError(msg); // a new document that was refused: nothing saved
    if (!existing) {
      pending = { kind, msg };
      router.replace(`${base}/${doc.id}`);
      return;
    }
    if (!editable(doc))
      pending = { kind, msg }; // the form gives way to the read-only view
    else if (kind === 'error') setError(msg);
    else setNotice(msg);
    onSaved(doc);
  }
  return { busy, error, notice, run, setError };
}

// ---------------------------------------------------------------------------
// Cancelling a POSTED document (D-106): the server writes reversing movements dated today and keeps the number.
// ---------------------------------------------------------------------------
export interface Cancellation {
  at: string;
  by: string;
  reason: string;
}

/** "Cancel …" button that opens a reason box. `onDone` gets the response body (the updated document). */
export function CancelPosted({
  url,
  label,
  explain,
  onDone,
}: {
  url: string;
  label: string;
  explain: string;
  onDone(body: unknown): void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const act = useAction();
  if (!open)
    return (
      <button type="button" className="btn danger" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  return (
    <div className="card stack" role="dialog" aria-label={label} style={{ flexBasis: '100%' }}>
      <p style={{ margin: 0 }}>{explain}</p>
      <Field label={t('docs.reasonRequired')}>
        <textarea
          className="in"
          value={reason}
          maxLength={500}
          rows={2}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Alerts error={act.error} notice="" />
      <div className="row">
        <button
          type="button"
          className="btn danger"
          disabled={act.busy || !reason.trim()}
          onClick={() =>
            void act.run(async () =>
              onDone(await api(url, { method: 'POST', body: { reason: reason.trim() } })),
            )
          }
        >
          {act.busy ? t('docs.cancelling') : t('docs.confirmCancel')}
        </button>
        <button type="button" className="btn" disabled={act.busy} onClick={() => setOpen(false)}>
          {t('common.keepIt')}
        </button>
      </div>
    </div>
  );
}

/** Who cancelled a posted document, when and why. */
export function CancelledNote({ c }: { c: Cancellation | null | undefined }) {
  if (!c) return null;
  return (
    <div className="error" role="note">
      {t('docs.cancelled')} <DateText value={c.at} time />
      {c.by && t('docs.by', { by: c.by })}
      {t('docs.itsStockMovementsWereReversed', { reason: c.reason })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Phase 4 (sales and money)
// ---------------------------------------------------------------------------
export interface CustomerRef extends Named {
  isActive: boolean;
  creditLimit: string;
  paymentTermsDays: number;
}

export const useCustomers = (enabled = true) =>
  useList<CustomerRef>(
    '/api/customers?limit=500',
    (b) => (b as { customers: CustomerRef[] }).customers.filter((c) => c.isActive),
    enabled,
  );

export interface TaxRateRef extends Named {
  kind: string;
  ratePct: string;
  isActive: boolean;
}

/** Tax rates for document lines; empty (and taxEnabled false) while tax is off (D-90). */
export function useTaxRates(enabled = true) {
  const [state, setState] = useState<{ taxEnabled: boolean; rates: TaxRateRef[] }>({
    taxEnabled: false,
    rates: [],
  });
  useEffect(() => {
    if (!enabled) return;
    api<{ taxEnabled: boolean; rates: TaxRateRef[] }>('/api/tax-rates')
      .then((b) => setState({ taxEnabled: b.taxEnabled, rates: b.rates.filter((r) => r.isActive) }))
      .catch(() => undefined);
  }, [enabled]);
  return state;
}

export const PAYMENT_METHOD_LABEL = (): Record<string, string> => ({
  cash: t('common.cash'),
  bank_transfer: t('docs.bankTransfer'),
  mobile_money: t('docs.mobileMoney'),
  cheque: t('docs.cheque'),
  other: t('common.other'),
  withholding: t('docs.withholdingReceipt'),
});
/** Methods a user can pick on the payment forms (withholding receipts have their own form on the document, D-123). */
// A function, not a list made once: the names must follow the screen language (D-151).
const pickableMethods = () => Object.entries(PAYMENT_METHOD_LABEL()).filter(([k]) => k !== 'withholding');

export function MethodSelect({
  value,
  onChange,
  label = t('common.method'),
}: {
  value: string;
  onChange(v: string): void;
  label?: string;
}) {
  return (
    <select className="in" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {pickableMethods().map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  );
}

/** Banner for printable documents until the owner has checked the layout against Ethiopian rules (Q15). */
export function LayoutNotVerified() {
  return (
    <p className="no-print muted" role="note">
      {t('docs.layoutNotVerifiedTheLegal')}
    </p>
  );
}
