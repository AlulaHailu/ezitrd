'use client';
// One return to a vendor. Each line names the batch the goods come from (from the purchase line when the
// return starts from a purchase). Credit per line: blank = the default credit (D-94). Posting takes the stock
// out of that batch and reduces what is owed to the vendor. D-125: VAT is added on top at the rate copied on the
// purchase the batch came from; the posted view shows it per rate.
// /purchase-returns/new?purchaseId=<id> starts from a posted purchase.
import { use, useEffect, useState, type FormEvent } from 'react';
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
  useVendors,
  type ItemRef,
  type Named,
} from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtDec, fmtMoney } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';
import { DISCARD_DRAFT, useConfirm } from '@/lib/confirm';
import { t } from '@/lib/i18n';

interface Return {
  id: string;
  number: string | null;
  status: string;
  cancellation: Cancellation | null;
  vendor: Named;
  store: Named;
  purchase: { id: string; number: string | null } | null;
  returnDate: string;
  note: string | null;
  creditTotal: string | null;
  subtotal: string;
  taxTotal: string;
  /** D-125: VAT copied from the purchase(s); empty on a draft or when nothing was taxed. */
  taxLines: { kind: string; ratePct: string; base: string; tax: string }[];
  lines: {
    id: string;
    item: ItemRef;
    batch: { id: string; batchNo: string };
    purchaseLineId: string | null;
    qty: string;
    creditAmount: string | null;
    taxAmount: string;
    unitCost?: string;
  }[];
}
interface PurchaseForReturn {
  id: string;
  number: string | null;
  vendor: Named;
  store: Named;
  lines: { id: string; item: ItemRef; qty: string; batch: { id: string; batchNo: string } | null }[];
}
interface Line {
  itemId: string;
  batchId: string;
  purchaseLineId: string | null;
  qty: string;
  creditAmount: string;
  current?: ItemRef;
  currentBatch?: { id: string; batchNo: string } | null;
}

export default function PurchaseReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const create = can('returns.create');
  const { doc, setDoc, loadError } = useDoc<Return>(
    isNew ? null : `/api/purchase-returns/${id}`,
    (b) => (b as { purchaseReturn: Return }).purchaseReturn,
  );
  if (!can('purchases.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!isNew && !doc) return <div className="muted">{t('common.loading')}</div>;
  if (isNew && !create) return <NoAccess />;
  return create && (isNew || doc!.status === 'draft') ? (
    <ReturnForm key={doc?.id ?? 'new'} ret={doc} onSaved={setDoc} />
  ) : (
    <ReturnView r={doc!} onChanged={setDoc} />
  );
}

const blank = (): Line => ({ itemId: '', batchId: '', purchaseLineId: null, qty: '', creditAmount: '' });

function ReturnForm({ ret, onSaved }: { ret: Return | null; onSaved(r: Return): void }) {
  const ask = useConfirm();
  const act = useDocFlow<Return>('/purchase-returns', ret, onSaved);
  const vendors = useVendors();
  const stores = useStores();
  const { items, error: itemsError } = useItems();
  const [purchase, setPurchase] = useState<{ id: string; number: string | null } | null>(
    ret?.purchase ?? null,
  );
  const [vendorId, setVendorId] = useState(ret?.vendor.id ?? '');
  const [storeId, setStoreId] = useState(ret?.store.id ?? '');
  const [date, setDate] = useState(ret?.returnDate ?? today());
  const [note, setNote] = useState(ret?.note ?? '');
  const [lines, setLines] = useState<Line[]>(
    ret?.lines.map((l) => ({
      itemId: l.item.id,
      batchId: l.batch.id,
      purchaseLineId: l.purchaseLineId,
      qty: l.qty,
      creditAmount: l.creditAmount ?? '',
      current: l.item,
      currentBatch: l.batch,
    })) ?? [blank()],
  );

  // New return from a purchase: same vendor and store, one line per purchase line (its batch).
  useEffect(() => {
    if (ret) return;
    const pid = new URLSearchParams(window.location.search).get('purchaseId');
    if (!pid) return;
    api<{ purchase: PurchaseForReturn }>(`/api/purchases/${pid}`)
      .then(({ purchase: p }) => {
        setPurchase({ id: p.id, number: p.number });
        setVendorId(p.vendor.id);
        setStoreId(p.store.id);
        setLines(
          p.lines.map((l) => ({
            itemId: l.item.id,
            batchId: l.batch?.id ?? '',
            purchaseLineId: l.id,
            qty: l.qty,
            creditAmount: '',
            current: l.item,
            currentBatch: l.batch,
          })),
        );
      })
      .catch((e) => act.setError(errorText(e)));
    // runs once, when the page opens
  }, []);

  const body = () => ({
    vendorId,
    storeId,
    returnDate: date,
    purchaseId: purchase?.id ?? null,
    note,
    lines: lines.map((l) => ({
      itemId: l.itemId,
      qty: l.qty.trim(),
      batchId: l.batchId || null,
      purchaseLineId: l.purchaseLineId,
      creditAmount: l.creditAmount.trim() || null,
    })),
  });

  const saveDraft = async () =>
    ret
      ? (
          await api<{ purchaseReturn: Return }>(`/api/purchase-returns/${ret.id}`, {
            method: 'PATCH',
            body: body(),
          })
        ).purchaseReturn
      : (await api<{ purchaseReturn: Return }>('/api/purchase-returns', { method: 'POST', body: body() }))
          .purchaseReturn;
  const step = (action: string, payload?: unknown) => async (d: Return) =>
    (
      await api<{ purchaseReturn: Return }>(`/api/purchase-returns/${d.id}/${action}`, {
        method: 'POST',
        body: payload,
      })
    ).purchaseReturn;

  function submit(e: FormEvent) {
    e.preventDefault();
    void act.run(saveDraft, null, t('common.draftSaved'));
  }

  const post = () => act.run(saveDraft, step('post'), t('purchaseReturns.doc.returnPostedTheStockIs'));

  async function discard() {
    if (!ret || !(await ask(DISCARD_DRAFT()))) return;
    void act.run(null, step('discard'), t('common.draftDiscarded'));
  }

  const fromPurchase = !!purchase;
  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/purchase-returns"
        backLabel={t('common.returnsToVendors')}
        title={
          ret
            ? t('purchaseReturns.doc.return', { number: docNo(ret.number) })
            : t('purchaseReturns.doc.newReturnToVendor')
        }
        status={ret?.status}
      />
      {purchase && (
        <p className="sub">
          {t('purchaseReturns.doc.returningGoodsFromPurchase')}{' '}
          <a className="link" href={`/purchases/${purchase.id}`}>
            {docNo(purchase.number)}
          </a>
        </p>
      )}
      <Alerts error={act.error || vendors.error || stores.error || itemsError} notice={act.notice} />
      <div className="card stack">
        <div className="row">
          <Field label={t('common.vendor')}>
            <select
              className="in"
              required
              disabled={fromPurchase}
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
            >
              <option value="">{t('common.chooseVendor')}</option>
              {vendors.rows.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('common.fromStore')}>
            <select className="in" required value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">{t('common.chooseStore')}</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('common.date')} grow={false} width={160}>
            <DateInput label={t('common.date')} required value={date} onChange={setDate} />
          </Field>
        </div>
      </div>
      <div className="card stack">
        <h2 className="h">{t('purchaseReturns.doc.itemsReturned')}</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('common.item')}</th>
                <th>{t('common.batch')}</th>
                <th className="num">{t('common.quantity')}</th>
                <th className="num">{t('purchaseReturns.doc.creditEtbBlankDefault')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td style={{ minWidth: 220 }}>
                    <ItemSelect
                      items={items}
                      value={l.itemId}
                      current={l.current}
                      label={t('common.itemLine', { v: i + 1 })}
                      onChange={(itemId) =>
                        setLines(setAt(lines, i, { itemId, batchId: '', purchaseLineId: null }))
                      }
                    />
                  </td>
                  <td style={{ minWidth: 220 }}>
                    <BatchSelect
                      itemId={l.itemId}
                      storeId={storeId}
                      value={l.batchId}
                      current={l.currentBatch}
                      label={t('purchaseReturns.doc.batchLine', { v: i + 1 })}
                      emptyLabel={t('purchaseReturns.doc.chooseBatch')}
                      required={!l.purchaseLineId}
                      onChange={(batchId) => setLines(setAt(lines, i, { batchId }))}
                    />
                  </td>
                  <td style={{ width: 120 }}>
                    <input
                      className="in"
                      aria-label={t('common.quantityLine', { v: i + 1 })}
                      inputMode="decimal"
                      required
                      value={l.qty}
                      onChange={(e) => setLines(setAt(lines, i, { qty: e.target.value }))}
                    />
                  </td>
                  <td style={{ width: 170 }}>
                    <input
                      className="in"
                      aria-label={t('purchaseReturns.doc.creditLine', { v: i + 1 })}
                      inputMode="decimal"
                      value={l.creditAmount}
                      onChange={(e) => setLines(setAt(lines, i, { creditAmount: e.target.value }))}
                    />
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
          {t('purchaseReturns.doc.postReturn')}
        </button>
        <button className="btn" disabled={act.busy}>
          {t('common.saveDraft')}
        </button>
        {ret && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void discard()}>
            {t('common.discardDraft')}
          </button>
        )}
      </div>
    </form>
  );
}

function ReturnView({ r, onChanged }: { r: Return; onChanged(r: Return): void }) {
  const { can } = useSession();
  const cost = r.lines.some((l) => l.unitCost !== undefined);
  return (
    <div className="stack">
      <DocHead
        back="/purchase-returns"
        backLabel={t('common.returnsToVendors')}
        title={t('purchaseReturns.doc.return', { number: docNo(r.number) })}
        status={r.status}
      >
        {r.status === 'posted' && can('purchases.cancel') && (
          <CancelPosted
            url={`/api/purchase-returns/${r.id}/cancel`}
            label={t('purchaseReturns.doc.cancelReturn')}
            explain={t('purchaseReturns.doc.theGoodsGoBackInto')}
            onDone={(b) => onChanged((b as { purchaseReturn: Return }).purchaseReturn)}
          />
        )}
      </DocHead>
      <CancelledNote c={r.cancellation} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {t('purchaseReturns.doc.from', { name: r.vendor.name, name2: r.store.name })}{' '}
          <DateText value={r.returnDate} />
          {r.purchase && (
            <>
              {' '}
              {t('purchaseReturns.doc.purchase')}{' '}
              <a className="link" href={`/purchases/${r.purchase.id}`}>
                {docNo(r.purchase.number)}
              </a>
            </>
          )}
          {r.creditTotal && t('purchaseReturns.doc.creditEtb', { creditTotal: fmtMoney(r.creditTotal) })}
        </p>
        {r.note && <p className="muted">{r.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('common.item')}</th>
              <th>{t('common.batch')}</th>
              <th className="num">{t('common.quantity')}</th>
              {cost && <th className="num">{t('common.costEachEtb')}</th>}
              <th className="num">{t('common.creditEtb')}</th>
              {r.taxLines.length > 0 && <th className="num">{t('purchaseReturns.doc.vatEtb')}</th>}
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td>{l.batch.batchNo}</td>
                <td className="num">{l.qty}</td>
                {cost && <td className="num">{l.unitCost}</td>}
                <td className="num">
                  {l.creditAmount ? fmtMoney(l.creditAmount) : t('purchaseReturns.doc.default')}
                </td>
                {r.taxLines.length > 0 && <td className="num">{fmtMoney(l.taxAmount)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.taxLines.length > 0 && (
        <div className="card tbl-wrap">
          <table className="tbl" aria-label={t('purchaseReturns.doc.creditWithVat')}>
            <tbody>
              <tr>
                <td>{t('purchaseReturns.doc.goodsCredit')}</td>
                <td className="num">{t('purchaseReturns.doc.etb', { subtotal: fmtMoney(r.subtotal) })}</td>
              </tr>
              {r.taxLines.map((tl) => (
                <tr key={`${tl.kind}${tl.ratePct}`}>
                  <td>
                    {t('purchaseReturns.doc.onAsOnThePurchase', {
                      kind: tl.kind.toUpperCase(),
                      ratePct: fmtDec(tl.ratePct),
                      base: fmtMoney(tl.base),
                    })}
                  </td>
                  <td className="num">{t('purchaseReturns.doc.etb2', { tax: fmtMoney(tl.tax) })}</td>
                </tr>
              ))}
              <tr>
                <td>
                  <strong>{t('purchaseReturns.doc.creditFromVendor')}</strong>
                </td>
                <td className="num">
                  <strong>{t('common.etb', { v: fmtMoney(r.creditTotal ?? '0') })}</strong>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
