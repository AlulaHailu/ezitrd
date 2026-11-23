'use client';
// Stock adjustments and opening stock (stock.view; creating and posting needs stock.adjust).
import { DocListPage, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { REASONS } from './reasons';
import { DateText } from '@/lib/dates';

interface Row {
  id: string;
  number: string | null;
  status: string;
  adjustmentDate: string;
  reason: string;
  store: Named;
  lineCount: number;
}

export default function AdjustmentsPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title="Stock adjustments"
      permission={can('stock.view')}
      createPermission={can('stock.adjust')}
      base="/adjustments"
      api="/api/adjustments"
      pick={(b) => (b as { adjustments: Row[] }).adjustments}
      statuses={['draft', 'posted', 'cancelled']}
      newLabel="New adjustment"
      searchHint="Search by number or store"
      columns={[
        { label: 'Date', render: (r) => <DateText value={r.adjustmentDate} /> },
        { label: 'Store', render: (r) => r.store.name },
        { label: 'Reason', render: (r) => REASONS[r.reason] ?? r.reason },
        { label: 'Lines', num: true, render: (r) => r.lineCount },
      ]}
    />
  );
}
