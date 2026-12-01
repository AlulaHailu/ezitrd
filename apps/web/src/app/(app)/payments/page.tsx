'use client';
// Payments: money in from customers and money out to vendors (payments.view; recording needs payments.record).
import { DocListPage, PAYMENT_METHOD_LABEL } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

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
      title={t('common.payments')}
      permission={can('payments.view')}
      createPermission={can('payments.record')}
      base="/payments"
      api="/api/payments"
      pick={(b) => (b as { payments: Row[] }).payments}
      statuses={['posted', 'void']}
      newLabel={t('common.recordPayment')}
      searchHint={t('payments.list.searchByNumberReferenceCustomer')}
      columns={[
        { label: t('common.date'), render: (r) => <DateText value={r.date} /> },
        {
          label: t('payments.list.direction'),
          render: (r) => (r.direction === 'in' ? t('payments.list.moneyIn') : t('payments.list.moneyOut')),
        },
        { label: t('payments.list.fromTo'), render: (r) => r.party.name },
        { label: t('common.method'), render: (r) => PAYMENT_METHOD_LABEL()[r.method] ?? r.method },
        { label: t('common.amountEtb'), num: true, render: (r) => fmtMoney(r.amount) },
        {
          label: t('payments.list.onAccountEtb'),
          num: true,
          render: (r) => (r.unallocated === '0.00' ? '—' : fmtMoney(r.unallocated)),
        },
      ]}
    />
  );
}
