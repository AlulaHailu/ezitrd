'use client';
// Customer returns = credit notes against one posted sale (sales.view; recording needs returns.create).
// A return is started from the sale ("Return goods"), so there is no "New" button here.
import { DocListPage, docNo, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';

interface Row {
  id: string;
  number: string | null;
  status: string;
  returnDate: string;
  creditTotal: string;
  customer: Named;
  sale: { id: string; number: string | null } | null;
}

export default function SalesReturnsPage() {
  const { can } = useSession();
  return (
    <>
      <DocListPage<Row>
        title="Customer returns"
        permission={can('sales.view')}
        createPermission={false}
        base="/sales-returns"
        api="/api/sales-returns"
        pick={(b) => (b as { salesReturns: Row[] }).salesReturns}
        statuses={['draft', 'posted', 'cancelled']}
        newLabel=""
        searchHint="Search by number, sale number or customer"
        columns={[
          { label: 'Date', render: (r) => <DateText value={r.returnDate} /> },
          { label: 'Customer', render: (r) => r.customer.name },
          { label: 'Sale', render: (r) => (r.sale ? docNo(r.sale.number) : '—') },
          {
            label: 'Credit (ETB)',
            num: true,
            render: (r) => (r.status === 'posted' ? fmtMoney(r.creditTotal) : '—'),
          },
        ]}
      />
      {can('returns.create') && (
        <p className="muted">To record a return, open the sale and choose “Return goods”.</p>
      )}
    </>
  );
}
