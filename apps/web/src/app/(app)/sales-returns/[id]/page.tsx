'use client';
// One customer return (credit note) against a posted sale (D-113). /sales-returns/new?saleId=<id> starts from the
// sale: one line per sale line, quantity empty. "Back on the shelf" = restocked at its original cost; "Damaged" =
// credited, no stock back. Posting credits the customer; the credit first settles what the sale still owes.
import { useRouter } from 'next/navigation';
import { use, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import {
  carryMessage,
  DocHead,
  docNo,
  setAt,
  today,
  useDoc,
  useStores,
  type ItemRef,
  type Named,
} from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtMoney } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';
import { DISCARD_DRAFT, useConfirm } from '@/lib/confirm';
import { t } from '@/lib/i18n';

interface Return {
  id: string;
  number: string | null;
  status: string;
  customer: Named;
  store: Named;
  sale: { id: string; number: string | null; saleDate: string } | null;
  returnDate: string;
  note: string | null;
  subtotal: string;
  taxTotal: string;
  creditTotal: string;
  appliedTotal: string;
  onAccount: string;
  lines: {
    id: string;
    saleLineId: string;
    item: ItemRef;
    qty: string;
    soldQty: string;
    returnable: string | null;
    restock: boolean;
    unitPrice: string;
    discountPct: string;
    lineTotal: string;
    taxAmount: string;
  }[];
}
interface SaleForReturn {
  id: string;
  number: string | null;
  customer: Named;
  store: Named;
  lines: { id: string; item: ItemRef; qty: string; unitPrice: string }[];
}
interface Line {
  saleLineId: string;
  item: ItemRef;
  sold: string;
  returnable: string | null;
  price: string;
  qty: string;
  restock: boolean;
}

export default function SalesReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const create = can('returns.create');
  const { doc, setDoc, loadError } = useDoc<Return>(
    isNew ? null : `/api/sales-returns/${id}`,
    (b) => (b as { salesReturn: Return }).salesReturn,
  );
  if (!can('sales.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!isNew && !doc) return <div className="muted">{t('common.loading')}</div>;
  if (isNew && !create) return <NoAccess />;
  const showForm = create && (doc ? doc.status === 'draft' : isNew);
  return showForm ? <ReturnForm ret={doc} onDone={setDoc} /> : <ReturnView r={doc!} />;
}

const isZero = (s: string) => s.trim() === '' || /^0*(\.0*)?$/.test(s.trim());

function ReturnForm({ ret, onDone }: { ret: Return | null; onDone(r: Return): void }) {
  const ask = useConfirm();
  const router = useRouter();
  const stores = useStores();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sale, setSale] = useState<{ id: string; number: string | null; customer: Named } | null>(
    ret?.sale ? { id: ret.sale.id, number: ret.sale.number, customer: ret.customer } : null,
  );
  const [storeId, setStoreId] = useState(ret?.store.id ?? '');
  const [date, setDate] = useState(ret?.returnDate ?? today());
  const [note, setNote] = useState(ret?.note ?? '');
  const [lines, setLines] = useState<Line[]>(
    ret?.lines.map((l) => ({
      saleLineId: l.saleLineId,
      item: l.item,
      sold: l.soldQty,
      returnable: l.returnable,
      price: l.unitPrice,
      qty: l.qty,
      restock: l.restock,
    })) ?? [],
  );

  // New return: load the sale and offer each of its lines.
  useEffect(() => {
    if (ret) return;
    const sid = new URLSearchParams(window.location.search).get('saleId');
    if (!sid) {
      setError(t('salesReturns.doc.openTheSaleAndChoose'));
      return;
    }
    api<{ sale: SaleForReturn }>(`/api/sales/${sid}`)
      .then(({ sale: s }) => {
        setSale({ id: s.id, number: s.number, customer: s.customer });
        setStoreId(s.store.id);
        setLines(
          s.lines.map((l) => ({
            saleLineId: l.id,
            item: l.item,
            sold: l.qty,
            returnable: null,
            price: l.unitPrice,
            qty: '',
            restock: true,
          })),
        );
      })
      .catch((e) => setError(errorText(e)));
    // runs once, when the page opens
  }, []);

  const chosen = lines.filter((l) => !isZero(l.qty));
  const body = () => ({
    ...(ret ? {} : { saleId: sale?.id }),
    storeId,
    returnDate: date,
    note,
    lines: chosen.map((l) => ({ saleLineId: l.saleLineId, qty: l.qty.trim(), restock: l.restock })),
  });

  async function saveDraft(): Promise<Return> {
    return ret
      ? (
          await api<{ salesReturn: Return }>(`/api/sales-returns/${ret.id}`, {
            method: 'PATCH',
            body: body(),
          })
        ).salesReturn
      : (await api<{ salesReturn: Return }>('/api/sales-returns', { method: 'POST', body: body() }))
          .salesReturn;
  }
  function finish(r: Return, msg: string, kind: 'notice' | 'error' = 'notice') {
    carryMessage(kind, msg);
    if (!ret) router.replace(`/sales-returns/${r.id}`);
    else onDone(r);
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await saveDraft();
      if (!ret) finish(r, t('common.draftSaved'));
      else setNotice(t('common.draftSaved'));
    });
  };
  const post = () =>
    run(async () => {
      const r = await saveDraft();
      try {
        const p = (await api<{ salesReturn: Return }>(`/api/sales-returns/${r.id}/post`, { method: 'POST' }))
          .salesReturn;
        finish(
          p,
          t('salesReturns.doc.returnPostedTheCustomerIs', {
            number: p.number,
            creditTotal: fmtMoney(p.creditTotal),
          }),
        );
      } catch (e) {
        if (ret) throw e; // the draft is saved; the refusal shows on it
        finish(r, errorText(e), 'error');
      }
    });
  async function discard() {
    if (!ret || !(await ask(DISCARD_DRAFT()))) return;
    void run(async () =>
      finish(
        (await api<{ salesReturn: Return }>(`/api/sales-returns/${ret.id}/discard`, { method: 'POST' }))
          .salesReturn,
        t('common.draftDiscarded'),
      ),
    );
  }

  const disabled = busy || !sale || chosen.length === 0;
  return (
    <form className="stack" onSubmit={save}>
      <DocHead
        quiet={busy}
        back="/sales-returns"
        backLabel={t('common.customerReturns')}
        title={
          ret
            ? t('salesReturns.doc.return', { number: docNo(ret.number) })
            : t('salesReturns.doc.newCustomerReturn')
        }
        status={ret?.status}
      />
      {sale && (
        <p className="sub">
          {t('salesReturns.doc.returningGoodsFromSale', { name: sale.customer.name })}{' '}
          <a className="link" href={`/sales/${sale.id}`}>
            {docNo(sale.number)}
          </a>
        </p>
      )}
      <Alerts error={error || stores.error} notice={notice} />
      <div className="card stack">
        <div className="row">
          <Field label={t('salesReturns.doc.backIntoStore')}>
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
        <h2 className="h">{t('salesReturns.doc.itemsReturnedLeaveEmptyFor')}</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('common.item')}</th>
                <th className="num">{t('salesReturns.doc.sold')}</th>
                <th className="num">{t('common.priceEtb')}</th>
                <th className="num">{t('salesReturns.doc.quantityReturned')}</th>
                <th>{t('salesReturns.doc.condition')}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.saleLineId}>
                  <td>
                    {l.item.sku} — {l.item.name}
                  </td>
                  <td className="num">
                    {l.sold}
                    {l.returnable && l.returnable !== l.sold && (
                      <div className="muted">
                        {t('salesReturns.doc.canStillBeReturned', { returnable: l.returnable })}
                      </div>
                    )}
                  </td>
                  <td className="num">{fmtMoney(l.price)}</td>
                  <td style={{ width: 140 }}>
                    <input
                      className="in"
                      aria-label={t('salesReturns.doc.quantityReturned2', { sku: l.item.sku })}
                      inputMode="decimal"
                      value={l.qty}
                      placeholder="0"
                      onChange={(e) => setLines(setAt(lines, i, { qty: e.target.value }))}
                    />
                  </td>
                  <td style={{ width: 210 }}>
                    <select
                      className="in"
                      aria-label={t('salesReturns.doc.condition2', { sku: l.item.sku })}
                      value={l.restock ? 'restock' : 'damaged'}
                      onChange={(e) => setLines(setAt(lines, i, { restock: e.target.value === 'restock' }))}
                    >
                      <option value="restock">{t('salesReturns.doc.backOnTheShelf')}</option>
                      <option value="damaged">{t('salesReturns.doc.damagedNoStockBack')}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Field label={t('common.note')}>
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="row">
        <button type="button" className="btn primary" disabled={disabled} onClick={() => void post()}>
          {t('salesReturns.doc.postReturn')}
        </button>
        <button className="btn" disabled={disabled}>
          {t('common.saveDraft')}
        </button>
        {ret && (
          <button type="button" className="btn" disabled={busy} onClick={() => discard()}>
            {t('common.discardDraft')}
          </button>
        )}
      </div>
    </form>
  );
}

function ReturnView({ r }: { r: Return }) {
  return (
    <div className="stack">
      <DocHead
        back="/sales-returns"
        backLabel={t('common.customerReturns')}
        title={t('salesReturns.doc.return', { number: docNo(r.number) })}
        status={r.status}
      />
      <div className="card">
        <p style={{ margin: 0 }}>
          {t('salesReturns.doc.into', { name: r.customer.name, name2: r.store.name })}{' '}
          <DateText value={r.returnDate} />
          {r.sale && (
            <>
              {' '}
              {t('salesReturns.doc.sale')}{' '}
              <a className="link" href={`/sales/${r.sale.id}`}>
                {docNo(r.sale.number)}
              </a>
            </>
          )}
        </p>
        {r.note && <p className="muted">{r.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('common.item')}</th>
              <th className="num">{t('common.quantity')}</th>
              <th>{t('salesReturns.doc.condition')}</th>
              <th className="num">{t('common.priceEtb')}</th>
              <th className="num">{t('common.creditEtb')}</th>
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td className="num">{l.qty}</td>
                <td>{l.restock ? t('salesReturns.doc.backOnTheShelf') : t('salesReturns.doc.damaged')}</td>
                <td className="num">{fmtMoney(l.unitPrice)}</td>
                <td className="num">{fmtMoney(l.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.status === 'posted' && (
        <div className="card">
          <p style={{ margin: 0 }}>
            {t('salesReturns.doc.creditEtb')} <strong>{fmtMoney(r.creditTotal)}</strong>
            {r.taxTotal !== '0.00' &&
              t('salesReturns.doc.taxIncludedEtb', { taxTotal: fmtMoney(r.taxTotal) })}
            {t('salesReturns.doc.settledOnTheSaleEtb', {
              appliedTotal: fmtMoney(r.appliedTotal),
              onAccount: fmtMoney(r.onAccount),
            })}
          </p>
        </div>
      )}
    </div>
  );
}
