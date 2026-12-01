'use client';
// Customer returns = credit notes against one posted sale (sales.view; recording needs returns.create).
// A return is started from the sale ("Return goods"), so there is no "New" button here.
import { DocListPage, docNo, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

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
        title={t('common.customerReturns')}
        permission={can('sales.view')}
        createPermission={false}
        base="/sales-returns"
        api="/api/sales-returns"
        pick={(b) => (b as { salesReturns: Row[] }).salesReturns}
        statuses={['draft', 'posted', 'cancelled']}
        newLabel=""
        searchHint={t('salesReturns.list.searchByNumberSaleNumber')}
        columns={[
          { label: t('common.date'), render: (r) => <DateText value={r.returnDate} /> },
          { label: t('common.customer'), render: (r) => r.customer.name },
          { label: t('common.sale'), render: (r) => (r.sale ? docNo(r.sale.number) : '—') },
          {
            label: t('common.creditEtb'),
            num: true,
            render: (r) => (r.status === 'posted' ? fmtMoney(r.creditTotal) : '—'),
          },
        ]}
      />
      {can('returns.create') && <p className="muted">{t('salesReturns.list.toRecordAReturnOpen')}</p>}
    </>
  );
}
