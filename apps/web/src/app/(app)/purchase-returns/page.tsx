'use client';
// Returns to vendors (purchases.view; creating and posting needs returns.create). Posting removes stock.
import { DocListPage, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

interface Row {
  id: string;
  number: string | null;
  status: string;
  returnDate: string;
  creditTotal: string | null;
  vendor: Named;
  store: Named;
}

export default function PurchaseReturnsPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title={t('common.returnsToVendors')}
      permission={can('purchases.view')}
      createPermission={can('returns.create')}
      base="/purchase-returns"
      api="/api/purchase-returns"
      pick={(b) => (b as { returns: Row[] }).returns}
      statuses={['draft', 'posted', 'cancelled']}
      newLabel={t('purchaseReturns.list.newReturn')}
      columns={[
        { label: t('common.date'), render: (r) => <DateText value={r.returnDate} /> },
        { label: t('common.vendor'), render: (r) => r.vendor.name },
        { label: t('common.store'), render: (r) => r.store.name },
        { label: t('common.creditEtb'), num: true, render: (r) => fmtMoney(r.creditTotal) },
      ]}
    />
  );
}
