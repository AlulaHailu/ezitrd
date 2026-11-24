'use client';
// Tax summary (reports.view; nav entry only while tax is on). For a period, by document date:
//   VAT (D-114a): output VAT (posted sales minus customer returns) minus input VAT (posted purchases minus returns
//   to vendors). Positive = to pay; negative = carried forward / refund.
//   Withholding (D-123): receipts customers gave us (to claim) and receipts we gave vendors (to pay over).
// Numbers come from the server; the browser does no money math. Check the figures with your accountant.
import { useEffect, useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { today } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtDec, fmtMoney } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';

interface TaxReport {
  taxEnabled: boolean;
  vat: {
    salesVat: string;
    salesReturnsVat: string;
    purchasesVat: string;
    purchaseReturnsVat: string;
    output: string;
    input: string;
    net: string;
  };
  withholding: {
    claimable: string;
    owed: string;
    receipts: {
      id: string;
      number: string;
      direction: 'in' | 'out';
      date: string;
      receiptNo: string;
      partyName: string;
      docId: string;
      docNumber: string | null;
      base: string;
      ratePct: string;
      amount: string;
    }[];
  };
}

const firstOfMonth = (d: string) => `${d.slice(0, 8)}01`;

export default function TaxSummaryPage() {
  const { can } = useSession();
  const [from, setFrom] = useState(firstOfMonth(today()));
  const [to, setTo] = useState(today());
  const [r, setR] = useState<TaxReport | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!from || !to || !can('reports.view')) return;
    setError('');
    api<TaxReport>(`/api/reports/tax?from=${from}&to=${to}`)
      .then(setR)
      .catch((e) => setError(errorText(e)));
  }, [from, to]);

  if (!can('reports.view')) return <NoAccess />;
  const net = r?.vat.net ?? '0.00';
  const negative = net.startsWith('-');
  return (
    <div className="stack">
      <div className="head">
        <h1>Tax summary</h1>
        <button type="button" className="btn no-print" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <Alerts error={error} notice="" />
      <div className="card stack">
        <div className="row no-print">
          <Field label="From" grow={false} width={200}>
            <DateInput label="From" value={from} onChange={setFrom} />
          </Field>
          <Field label="To" grow={false} width={200}>
            <DateInput label="To" value={to} onChange={setTo} />
          </Field>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          Posted documents dated <DateText value={from} /> to <DateText value={to} />. Cancelled documents and
          void receipts are left out. Check these figures with your accountant before you file.
        </p>
      </div>
      {r && (
        <>
          <div className="card">
            <h2 className="h">VAT</h2>
            <table className="tbl" style={{ maxWidth: 520 }} aria-label="VAT">
              <tbody>
                <Row label="VAT on sales" v={r.vat.salesVat} />
                <Row label="less VAT on customer returns" v={r.vat.salesReturnsVat} />
                <Row label="Output VAT" v={r.vat.output} strong />
                <Row label="VAT on purchases" v={r.vat.purchasesVat} />
                <Row label="less VAT on returns to vendors" v={r.vat.purchaseReturnsVat} />
                <Row label="Input VAT" v={r.vat.input} strong />
                <Row
                  label={
                    negative ? 'Input VAT is higher (carry forward / refund)' : 'VAT to pay (output − input)'
                  }
                  v={negative ? net.slice(1) : net}
                  strong
                />
              </tbody>
            </table>
          </div>
          <div className="card stack">
            <h2 className="h">Withholding</h2>
            <table className="tbl" style={{ maxWidth: 520 }} aria-label="Withholding totals">
              <tbody>
                <Row label="Withheld by customers (to claim)" v={r.withholding.claimable} strong />
                <Row label="Withheld from vendors (to pay over)" v={r.withholding.owed} strong />
              </tbody>
            </table>
            {r.withholding.receipts.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                No withholding receipts in this period.
              </p>
            ) : (
              <div className="tbl-wrap">
                <table className="tbl" aria-label="Withholding receipts">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Receipt</th>
                      <th>Who</th>
                      <th>Document</th>
                      <th className="num">Before VAT (ETB)</th>
                      <th className="num">Rate %</th>
                      <th className="num">Withheld (ETB)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.withholding.receipts.map((w) => (
                      <tr key={w.id}>
                        <td>
                          <DateText value={w.date} />
                        </td>
                        <td>
                          <a className="link" href={`/payments/${w.id}`}>
                            {w.receiptNo}
                          </a>
                        </td>
                        <td>
                          {w.partyName}{' '}
                          <span className="muted">
                            {w.direction === 'in' ? '(customer withheld)' : '(we withheld)'}
                          </span>
                        </td>
                        <td>
                          <a
                            className="link"
                            href={`/${w.direction === 'in' ? 'sales' : 'purchases'}/${w.docId}`}
                          >
                            {w.docNumber ?? '—'}
                          </a>
                        </td>
                        <td className="num">{fmtMoney(w.base)}</td>
                        <td className="num">{fmtDec(w.ratePct)}</td>
                        <td className="num">{fmtMoney(w.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Row({ label, v, strong = false }: { label: string; v: string; strong?: boolean }) {
  return (
    <tr>
      <td>{strong ? <strong>{label}</strong> : label}</td>
      <td className="num">{strong ? <strong>ETB {fmtMoney(v)}</strong> : `ETB ${fmtMoney(v)}`}</td>
    </tr>
  );
}
