'use client';
// Printable purchase order. Plain layout; marked "layout not verified" like the invoice (Q15).
import { use } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { useBranding } from '@/lib/branding';
import { LayoutNotVerified, useDoc, type ItemRef, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, fmtDec, fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import { dec, money, type Dec } from '@ezitrd/shared';

interface Order {
  id: string;
  number: string;
  status: string;
  vendor: Named;
  orderDate: string;
  expectedDeliveryDate: string | null;
  deliverToStore: Named | null;
  currency: string;
  note: string | null;
  lines: { id: string; item: ItemRef; qtyOrdered: string; unitPrice: string }[];
}

export default function PurchaseOrderPrint({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const { branding } = useBranding();
  const { doc: o, loadError } = useDoc<Order>(
    `/api/purchase-orders/${id}`,
    (b) => (b as { order: Order }).order,
  );
  if (!can('orders.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!o) return <div className="muted">Loading…</div>;
  const amount = (l: Order['lines'][number]) => money(dec(l.qtyOrdered).times(dec(l.unitPrice)));
  const total = money(o.lines.reduce((s: Dec, l) => s.plus(dec(amount(l))), dec('0')));
  return (
    <div className="stack">
      <div className="row no-print">
        <a className="link" href={`/purchase-orders/${o.id}`}>
          ← Back to the order
        </a>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <LayoutNotVerified />
      <div className="printdoc">
        <h1 style={{ marginTop: 0 }}>{branding?.companyName}</h1>
        <h2>
          Purchase order {o.number}
          {o.status === 'draft' && ' (draft)'}
        </h2>
        <p>
          To: {o.vendor.name}
          <br />
          Date: <DateText value={o.orderDate} />
          {o.expectedDeliveryDate && (
            <>
              <br />
              Expected delivery: <DateText value={o.expectedDeliveryDate} />
            </>
          )}
          {o.deliverToStore && (
            <>
              <br />
              Deliver to: {o.deliverToStore.name}
            </>
          )}
        </p>
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Qty</th>
              <th className="num">Price ({o.currency})</th>
              <th className="num">Amount ({o.currency})</th>
            </tr>
          </thead>
          <tbody>
            {o.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td className="num">{l.qtyOrdered}</td>
                <td className="num">{fmtDec(l.unitPrice, 2)}</td>
                <td className="num">{fmtMoney(amount(l))}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>
                <strong>Total ({o.currency})</strong>
              </td>
              <td className="num">
                <strong>{fmtMoney(total)}</strong>
              </td>
            </tr>
          </tfoot>
        </table>
        {o.note && <p>{o.note}</p>}
      </div>
    </div>
  );
}
