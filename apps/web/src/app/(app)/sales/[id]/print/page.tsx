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

export default function InvoicePrint({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const { branding } = useBranding();
  const { doc: s, loadError } = useDoc<Sale>(`/api/sales/${id}`, (b) => (b as { sale: Sale }).sale);
  if (!can('sales.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!s) return <div className="muted">Loading…</div>;
  return (
    <div className="stack">
      <div className="row no-print">
        <a className="link" href={`/sales/${s.id}`}>
          ← Back to the sale
        </a>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <LayoutNotVerified />
      <div className="printdoc">
        <h1 style={{ marginTop: 0 }}>{branding?.companyName}</h1>
        <h2>
          {s.status === 'posted' ? 'Invoice' : 'Draft (not an invoice)'} {docNo(s.number)}
        </h2>
        <p>
          Date: <DateText value={s.saleDate} />
          <br />
          Customer: {s.customer.name}
          <br />
          {s.paymentType === 'cash' ? 'Cash sale' : 'Credit sale'}
          {s.dueDate && (
            <>
              {' · due '}
              <DateText value={s.dueDate} />
            </>
          )}
        </p>
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Qty</th>
              <th className="num">Price</th>
              <th className="num">Discount %</th>
              <th className="num">Amount (ETB)</th>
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
              <td colSpan={4}>Subtotal after discount</td>
              <td className="num">{fmtMoney(subtract(s.grandTotal, s.taxTotal))}</td>
            </tr>
            {s.taxLines.map((t) => (
              <tr key={`${t.kind}${t.ratePct}`}>
                <td colSpan={4}>
                  {t.kind.toUpperCase()} {fmtDec(t.ratePct)}% on {fmtMoney(t.base)}
                </td>
                <td className="num">{fmtMoney(t.tax)}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={4}>
                <strong>Total (ETB)</strong>
              </td>
              <td className="num">
                <strong>{fmtMoney(s.grandTotal)}</strong>
              </td>
            </tr>
            <tr>
              <td colSpan={4}>Paid</td>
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
