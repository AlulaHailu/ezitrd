'use client';
// Payments: money in from customers and money out to vendors (payments.view; recording needs payments.record).
import { DocListPage, PAYMENT_METHOD_LABEL } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';

interface Row {
  id: string;
  number: string;
  status: string;
  direction: 'in' | 'out';
  date: string;
  amount: string;
  method: string;
  reference: string | null;
  party: { kind: string; id: string; name: string };
  unallocated: string;
}

export default function PaymentsPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title="Payments"
      permission={can('payments.view')}
      createPermission={can('payments.record')}
      base="/payments"
      api="/api/payments"
      pick={(b) => (b as { payments: Row[] }).payments}
      statuses={['posted', 'void']}
      newLabel="Record payment"
      searchHint="Search by number, reference, customer or vendor"
      columns={[
        { label: 'Date', render: (r) => <DateText value={r.date} /> },
        { label: 'Direction', render: (r) => (r.direction === 'in' ? 'Money in' : 'Money out') },
        { label: 'From / to', render: (r) => r.party.name },
        { label: 'Method', render: (r) => PAYMENT_METHOD_LABEL[r.method] ?? r.method },
        { label: 'Amount (ETB)', num: true, render: (r) => fmtMoney(r.amount) },
        {
          label: 'On account (ETB)',
          num: true,
          render: (r) => (r.unallocated === '0.00' ? '—' : fmtMoney(r.unallocated)),
        },
      ]}
    />
  );
}
