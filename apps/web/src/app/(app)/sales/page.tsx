'use client';
// Sales (sales.view; selling needs sales.create). Posting takes the stock and fixes the amounts.
import { DocListPage, StatusPill, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';

interface Row {
  id: string;
  number: string | null;
  status: string;
  paymentType: string;
  saleDate: string;
  dueDate: string | null;
  customer: Named;
  store: Named;
  grandTotal: string;
  outstanding: string;
  paymentStatus: string;
}

export default function SalesPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title="Sales"
      permission={can('sales.view')}
      createPermission={can('sales.create')}
      base="/sales"
      api="/api/sales"
      pick={(b) => (b as { sales: Row[] }).sales}
      statuses={['draft', 'posted', 'cancelled']}
      newLabel="New sale"
      searchHint="Search by number or customer"
      columns={[
        { label: 'Date', render: (r) => <DateText value={r.saleDate} /> },
        { label: 'Customer', render: (r) => r.customer.name },
        { label: 'Type', render: (r) => (r.paymentType === 'cash' ? 'Cash' : 'Credit') },
        { label: 'Due', render: (r) => (r.dueDate ? <DateText value={r.dueDate} /> : '—') },
        { label: 'Total (ETB)', num: true, render: (r) => fmtMoney(r.grandTotal) },
        {
          label: 'Owed (ETB)',
          num: true,
          render: (r) => (r.status === 'posted' ? fmtMoney(r.outstanding) : '—'),
        },
        {
          label: 'Payment',
          render: (r) => (r.status === 'posted' ? <StatusPill status={r.paymentStatus} /> : '—'),
        },
      ]}
    />
  );
}
