'use client';
// Transfers between stores (transfers.view; creating needs transfers.create, receiving transfers.receive).
import { DocListPage, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { DateText } from '@/lib/dates';

interface Row {
  id: string;
  number: string | null;
  status: string;
  transferDate: string;
  receivedDate: string | null;
  fromStore: Named;
  toStore: Named;
  lineCount: number;
}

export default function TransfersPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title="Transfers"
      permission={can('transfers.view')}
      createPermission={can('transfers.create')}
      base="/transfers"
      api="/api/transfers"
      pick={(b) => (b as { transfers: Row[] }).transfers}
      statuses={['draft', 'in_transit', 'received', 'cancelled']}
      newLabel="New transfer"
      searchHint="Search by number or store"
      columns={[
        { label: 'From', render: (r) => r.fromStore.name },
        { label: 'To', render: (r) => r.toStore.name },
        { label: 'Sent', render: (r) => <DateText value={r.transferDate} /> },
        { label: 'Received', render: (r) => <DateText value={r.receivedDate} /> },
        { label: 'Lines', num: true, render: (r) => r.lineCount },
      ]}
    />
  );
}
