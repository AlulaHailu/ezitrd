'use client';
// Stock adjustments and opening stock (stock.view; creating and posting needs stock.adjust).
import { DocListPage, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { REASONS } from './reasons';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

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
      title={t('adjustments.list.stockAdjustments')}
      permission={can('stock.view')}
      createPermission={can('stock.adjust')}
      base="/adjustments"
      api="/api/adjustments"
      pick={(b) => (b as { adjustments: Row[] }).adjustments}
      statuses={['draft', 'posted', 'cancelled']}
      newLabel={t('adjustments.list.newAdjustment')}
      searchHint={t('adjustments.list.searchByNumberOrStore')}
      columns={[
        { label: t('common.date'), render: (r) => <DateText value={r.adjustmentDate} /> },
        { label: t('common.store'), render: (r) => r.store.name },
        { label: t('adjustments.list.reason'), render: (r) => REASONS[r.reason] ?? r.reason },
        { label: t('adjustments.list.lines'), num: true, render: (r) => r.lineCount },
      ]}
    />
  );
}
