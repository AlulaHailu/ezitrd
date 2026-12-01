'use client';
// Sales (sales.view; selling needs sales.create). Posting takes the stock and fixes the amounts.
import { DocListPage, StatusPill, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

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
      title={t('common.sales')}
      permission={can('sales.view')}
      createPermission={can('sales.create')}
      base="/sales"
      api="/api/sales"
      pick={(b) => (b as { sales: Row[] }).sales}
      statuses={['draft', 'posted', 'cancelled']}
      newLabel={t('sales.list.newSale')}
      searchHint={t('sales.list.searchByNumberOrCustomer')}
      columns={[
        { label: t('common.date'), render: (r) => <DateText value={r.saleDate} /> },
        { label: t('common.customer'), render: (r) => r.customer.name },
        {
          label: t('common.type'),
          render: (r) => (r.paymentType === 'cash' ? t('common.cash') : t('sales.list.credit')),
        },
        { label: t('sales.list.due'), render: (r) => (r.dueDate ? <DateText value={r.dueDate} /> : '—') },
        { label: t('common.totalEtb'), num: true, render: (r) => fmtMoney(r.grandTotal) },
        {
          label: t('common.owedEtb'),
          num: true,
          render: (r) => (r.status === 'posted' ? fmtMoney(r.outstanding) : '—'),
        },
        {
          label: t('common.payment'),
          render: (r) => (r.status === 'posted' ? <StatusPill status={r.paymentStatus} /> : '—'),
        },
      ]}
    />
  );
}
