'use client';
// Transfers between stores (transfers.view; creating needs transfers.create, receiving transfers.receive).
import { DocListPage, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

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
      title={t('common.transfers')}
      permission={can('transfers.view')}
      createPermission={can('transfers.create')}
      base="/transfers"
      api="/api/transfers"
      pick={(b) => (b as { transfers: Row[] }).transfers}
      statuses={['draft', 'in_transit', 'received', 'cancelled']}
      newLabel={t('transfers.list.newTransfer')}
      searchHint={t('transfers.list.searchByNumberOrStore')}
      columns={[
        { label: t('common.from'), render: (r) => r.fromStore.name },
        { label: t('common.to'), render: (r) => r.toStore.name },
        { label: t('transfers.list.sent'), render: (r) => <DateText value={r.transferDate} /> },
        { label: t('common.received'), render: (r) => <DateText value={r.receivedDate} /> },
        { label: t('transfers.list.lines'), num: true, render: (r) => r.lineCount },
      ]}
    />
  );
}
