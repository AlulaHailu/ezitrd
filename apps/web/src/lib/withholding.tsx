'use client';
// Withholding receipt card on a posted sale or purchase (D-123, D-124). Shown only while tax is on (the API sends
// `withholding: null` otherwise). The server works out base x rate for every withholding rate; the browser does no
// money math, it only shows the suggested amount for the chosen rate. The amount may be typed because the paper
// receipt is the fact. One live receipt per document: void it on the payment page to record another.
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { DateInput, DateText } from './dates';
import { today } from './docs';
import { useSession } from './session';
import { Alerts, errorText, Field, fmtDec, fmtMoney } from './ui';

export interface WithholdingInfo {
  receipt: {
    id: string;
    number: string;
    receiptNo: string;
    date: string;
    amount: string;
    ratePct: string;
  } | null;
  base: string;
  canRecord: boolean;
  suggested: boolean;
  rates: { id: string; name: string; ratePct: string; amount: string }[];
}

export function WithholdingCard({
  info,
  direction,
  docId,
  onRecorded,
}: {
  info: WithholdingInfo | null | undefined;
  direction: 'in' | 'out';
  docId: string;
  onRecorded(): void;
}) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const [rateId, setRateId] = useState('');
  const [amount, setAmount] = useState('');
  const [receiptNo, setReceiptNo] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!info) return null;
  const mayRecord = info.canRecord && can('payments.record') && info.rates.length > 0;
  if (!info.receipt && !mayRecord && !(info.canRecord && info.suggested)) return null;

  const who = direction === 'in' ? 'The customer' : 'We';
  function pickRate(id: string) {
    setRateId(id);
    setAmount(info!.rates.find((r) => r.id === id)?.amount ?? '');
  }
  function start() {
    setOpen(true);
    if (!rateId && info!.rates[0]) pickRate(info!.rates[0].id);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/withholdings', {
        method: 'POST',
        body: { direction, docId, date, taxRateId: rateId, receiptNo, amount: amount.trim() || undefined },
      });
      setOpen(false);
      onRecorded();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack" aria-label="Withholding">
      <h2 className="h">Withholding</h2>
      {info.receipt ? (
        <p style={{ margin: 0 }}>
          Withholding receipt <strong>{info.receipt.receiptNo}</strong> ·{' '}
          <DateText value={info.receipt.date} /> · {fmtDec(info.receipt.ratePct)}% · ETB{' '}
          {fmtMoney(info.receipt.amount)} ·{' '}
          <a className="link" href={`/payments/${info.receipt.id}`}>
            {info.receipt.number}
          </a>
        </p>
      ) : (
        <>
          <p style={{ margin: 0 }} className={info.suggested ? '' : 'muted'}>
            {info.suggested
              ? `${who} probably ${direction === 'in' ? 'withholds' : 'withhold'} tax on this ${direction === 'in' ? 'sale' : 'purchase'}: the amount before VAT is ETB ${fmtMoney(info.base)}. `
              : `Amount before VAT: ETB ${fmtMoney(info.base)}. `}
            {direction === 'in'
              ? 'Record the receipt the customer gave you; it settles that part of the sale.'
              : 'Record the receipt you gave the vendor; it settles that part of what you owe.'}
          </p>
          {info.rates.length === 0 && (
            <p className="muted" style={{ margin: 0 }}>
              Add a withholding rate in Settings → Tax first.
            </p>
          )}
          {mayRecord && !open && (
            <div>
              <button type="button" className="btn" onClick={start}>
                Record withholding receipt
              </button>
            </div>
          )}
          {open && (
            <form className="stack" onSubmit={submit}>
              <div className="row wrap">
                <Field label="Rate">
                  <select className="in" value={rateId} onChange={(e) => pickRate(e.target.value)} required>
                    {info.rates.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({fmtDec(r.ratePct)}%)
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Amount withheld (ETB)">
                  <input className="in" value={amount} onChange={(e) => setAmount(e.target.value)} required />
                </Field>
                <Field label="Receipt number">
                  <input
                    className="in"
                    value={receiptNo}
                    maxLength={100}
                    onChange={(e) => setReceiptNo(e.target.value)}
                    required
                  />
                </Field>
                <Field label="Date">
                  <DateInput label="Date" value={date} onChange={setDate} required />
                </Field>
              </div>
              <p className="muted" style={{ margin: 0 }}>
                Suggested: amount before VAT × rate. Type the amount on the receipt if it differs.
              </p>
              <Alerts error={error} notice="" />
              <div className="row">
                <button type="submit" className="btn primary" disabled={busy}>
                  Save receipt
                </button>
                <button type="button" className="btn" onClick={() => setOpen(false)} disabled={busy}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
