'use client';
// Purchases = goods received (purchases.view; recording needs purchases.create). Posting adds stock.
import { DocListPage, StatusPill, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { fmtMoney } from '@/lib/ui';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

interface Row {
  id: string;
  number: string | null;
  status: string;
  purchaseDate: string;
  vendorInvoiceNo: string | null;
  vendor: Named;
  store: Named;
  goodsTotal: string;
  paymentStatus: string;
}

export default function PurchasesPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title={t('common.purchases')}
      permission={can('purchases.view')}
      createPermission={can('purchases.create')}
      base="/purchases"
      api="/api/purchases"
      pick={(b) => (b as { purchases: Row[] }).purchases}
      statuses={['draft', 'posted', 'cancelled']}
      newLabel={t('purchases.list.newPurchase')}
      searchHint={t('purchases.list.searchByNumberVendorOr')}
      columns={[
        { label: t('common.date'), render: (r) => <DateText value={r.purchaseDate} /> },
        { label: t('common.vendor'), render: (r) => r.vendor.name },
        { label: t('common.store'), render: (r) => r.store.name },
        { label: t('purchases.list.vendorInvoice'), render: (r) => r.vendorInvoiceNo ?? '—' },
        { label: t('purchases.list.goodsEtb'), num: true, render: (r) => fmtMoney(r.goodsTotal) },
        {
          label: t('common.payment'),
          render: (r) => (r.status === 'posted' ? <StatusPill status={r.paymentStatus} /> : '—'),
        },
      ]}
    />
  );
}
