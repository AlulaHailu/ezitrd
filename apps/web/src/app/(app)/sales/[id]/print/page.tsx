'use client';
// Printable invoice for a posted sale. Plain layout on purpose: the legal content of an Ethiopian invoice
// (TIN lines, wording, e-invoice IRN/QR) is still open (Q15), so the page says "layout not verified".
import { dec, money } from '@ezitrd/shared';
import { use } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { useBranding } from '@/lib/branding';
import { docNo, LayoutNotVerified, useDoc } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, fmtDec, fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import type { Sale } from '../page';
import { t } from '@/lib/i18n';

export default function InvoicePrint({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const { branding } = useBranding();
  const { doc: s, loadError } = useDoc<Sale>(`/api/sales/${id}`, (b) => (b as { sale: Sale }).sale);
  if (!can('sales.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!s) return <div className="muted">{t('common.loading')}</div>;
  return (
    <div className="stack">
      <div className="row no-print">
        <a className="link" href={`/sales/${s.id}`}>
          {t('sales.doc.print.backToTheSale')}
        </a>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          {t('common.print')}
        </button>
      </div>
      <LayoutNotVerified />
      <div className="printdoc">
        <h1 style={{ marginTop: 0 }}>{branding?.companyName}</h1>
        <h2>
          {s.status === 'posted' ? t('sales.doc.print.invoice') : t('sales.doc.print.draftNotAnInvoice')}{' '}
          {docNo(s.number)}
        </h2>
        <p>
          {t('sales.doc.print.date')} <DateText value={s.saleDate} />
          <br />
          {t('sales.doc.print.customer', { name: s.customer.name })}
          <br />
          {s.paymentType === 'cash' ? t('sales.doc.print.cashSale') : t('sales.doc.print.creditSale')}
          {s.dueDate && (
            <>
              {' '}
              {t('sales.doc.print.due')} <DateText value={s.dueDate} />
            </>
          )}
        </p>
        <table>
          <thead>
            <tr>
              <th>{t('common.item')}</th>
              <th className="num">{t('sales.doc.print.qty')}</th>
              <th className="num">{t('sales.doc.print.price')}</th>
              <th className="num">{t('common.discount')}</th>
              <th className="num">{t('common.amountEtb')}</th>
            </tr>
          </thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td className="num">{l.qty}</td>
                <td className="num">{fmtMoney(l.unitPrice)}</td>
                <td className="num">{l.discountPct}</td>
                <td className="num">{fmtMoney(l.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4}>{t('sales.doc.print.subtotalAfterDiscount')}</td>
              <td className="num">{fmtMoney(subtract(s.grandTotal, s.taxTotal))}</td>
            </tr>
            {s.taxLines.map((tl) => (
              <tr key={`${tl.kind}${tl.ratePct}`}>
                <td colSpan={4}>
                  {t('common.on', {
                    kind: tl.kind.toUpperCase(),
                    ratePct: fmtDec(tl.ratePct),
                    base: fmtMoney(tl.base),
                  })}
                </td>
                <td className="num">{fmtMoney(tl.tax)}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={4}>
                <strong>{t('common.totalEtb')}</strong>
              </td>
              <td className="num">
                <strong>{fmtMoney(s.grandTotal)}</strong>
              </td>
            </tr>
            <tr>
              <td colSpan={4}>{t('common.paid')}</td>
              <td className="num">{fmtMoney(s.paidTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

/** a − b on money strings, with decimal maths. */
function subtract(a: string, b: string): string {
  return money(dec(a).minus(dec(b)));
}
