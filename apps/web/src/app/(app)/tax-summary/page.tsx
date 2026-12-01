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
import { t } from '@/lib/i18n';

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
        <h1>{t('taxSummary.list.taxSummary')}</h1>
        <button type="button" className="btn no-print" onClick={() => window.print()}>
          {t('common.print')}
        </button>
      </div>
      <Alerts error={error} notice="" />
      <div className="card stack">
        <div className="row no-print">
          <Field label={t('common.from')} grow={false} width={200}>
            <DateInput label={t('common.from')} value={from} onChange={setFrom} />
          </Field>
          <Field label={t('common.to')} grow={false} width={200}>
            <DateInput label={t('common.to')} value={to} onChange={setTo} />
          </Field>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {t('taxSummary.list.postedDocumentsDated')} <DateText value={from} /> {t('taxSummary.list.to')}{' '}
          <DateText value={to} />
          {t('taxSummary.list.cancelledDocumentsAndVoidReceipts')}
        </p>
      </div>
      {r && (
        <>
          <div className="card">
            <h2 className="h">{t('taxSummary.list.vat')}</h2>
            <table className="tbl" style={{ maxWidth: 520 }} aria-label={t('taxSummary.list.vat')}>
              <tbody>
                <Row label={t('taxSummary.list.vatOnSales')} v={r.vat.salesVat} />
                <Row label={t('taxSummary.list.lessVatOnCustomerReturns')} v={r.vat.salesReturnsVat} />
                <Row label={t('taxSummary.list.outputVat')} v={r.vat.output} strong />
                <Row label={t('taxSummary.list.vatOnPurchases')} v={r.vat.purchasesVat} />
                <Row label={t('taxSummary.list.lessVatOnReturnsTo')} v={r.vat.purchaseReturnsVat} />
                <Row label={t('taxSummary.list.inputVat')} v={r.vat.input} strong />
                <Row
                  label={
                    negative
                      ? t('taxSummary.list.inputVatIsHigherCarry')
                      : t('taxSummary.list.vatToPayOutputInput')
                  }
                  v={negative ? net.slice(1) : net}
                  strong
                />
              </tbody>
            </table>
          </div>
          <div className="card stack">
            <h2 className="h">{t('common.withholding')}</h2>
            <table
              className="tbl"
              style={{ maxWidth: 520 }}
              aria-label={t('taxSummary.list.withholdingTotals')}
            >
              <tbody>
                <Row
                  label={t('taxSummary.list.withheldByCustomersToClaim')}
                  v={r.withholding.claimable}
                  strong
                />
                <Row label={t('taxSummary.list.withheldFromVendorsToPay')} v={r.withholding.owed} strong />
              </tbody>
            </table>
            {r.withholding.receipts.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                {t('taxSummary.list.noWithholdingReceiptsInThis')}
              </p>
            ) : (
              <div className="tbl-wrap">
                <table className="tbl" aria-label={t('taxSummary.list.withholdingReceipts')}>
                  <thead>
                    <tr>
                      <th>{t('common.date')}</th>
                      <th>{t('taxSummary.list.receipt')}</th>
                      <th>{t('taxSummary.list.who')}</th>
                      <th>{t('common.document')}</th>
                      <th className="num">{t('taxSummary.list.beforeVatEtb')}</th>
                      <th className="num">{t('taxSummary.list.rate')}</th>
                      <th className="num">{t('taxSummary.list.withheldEtb')}</th>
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
                            {w.direction === 'in'
                              ? t('taxSummary.list.customerWithheld')
                              : t('taxSummary.list.weWithheld')}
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
      <td className="num">
        {strong ? (
          <strong>{t('common.etb', { v: fmtMoney(v) })}</strong>
        ) : (
          t('common.etb', { v: fmtMoney(v) })
        )}
      </td>
    </tr>
  );
}
