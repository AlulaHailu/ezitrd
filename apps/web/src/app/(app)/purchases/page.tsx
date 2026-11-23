'use client';
// Purchases = goods received (purchases.view; recording needs purchases.create). Posting adds stock.
import { DocListPage, StatusPill, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';

interface Row {
  id: string;
  number: string | null;
  status: string;
  purchaseDate: string;
  vendorInvoiceNo: string | null;
  vendor: Named;
  store: Named;
  goodsTotal: string;
  paymentStatus: string;
}

export default function PurchasesPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title="Purchases"
      permission={can('purchases.view')}
      createPermission={can('purchases.create')}
      base="/purchases"
      api="/api/purchases"
      pick={(b) => (b as { purchases: Row[] }).purchases}
      statuses={['draft', 'posted', 'cancelled']}
      newLabel="New purchase"
      searchHint="Search by number, vendor or vendor invoice"
      columns={[
        { label: 'Date', render: (r) => <DateText value={r.purchaseDate} /> },
        { label: 'Vendor', render: (r) => r.vendor.name },
        { label: 'Store', render: (r) => r.store.name },
        { label: 'Vendor invoice', render: (r) => r.vendorInvoiceNo ?? '—' },
        { label: 'Goods (ETB)', num: true, render: (r) => fmtMoney(r.goodsTotal) },
        {
          label: 'Payment',
          render: (r) => (r.status === 'posted' ? <StatusPill status={r.paymentStatus} /> : '—'),
        },
      ]}
    />
  );
}
