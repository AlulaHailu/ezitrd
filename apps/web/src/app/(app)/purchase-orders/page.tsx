'use client';
// Purchase orders (orders.view; creating and editing needs orders.manage). Orders never move stock.
import { DocListPage, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

interface Row {
  id: string;
  number: string | null;
  status: string;
  orderDate: string;
  expectedDeliveryDate: string | null;
  currency: string;
  vendor: Named;
  qtyOrdered: string;
  qtyReceived: string;
}

export default function PurchaseOrdersPage() {
  const { can } = useSession();
  return (
    <DocListPage<Row>
      title={t('common.purchaseOrders')}
      permission={can('orders.view')}
      createPermission={can('orders.manage')}
      base="/purchase-orders"
      api="/api/purchase-orders"
      pick={(b) => (b as { orders: Row[] }).orders}
      statuses={['draft', 'sent', 'partially_received', 'received', 'closed', 'cancelled']}
      newLabel={t('purchaseOrders.list.newOrder')}
      columns={[
        { label: t('common.vendor'), render: (r) => r.vendor.name },
        { label: t('purchaseOrders.list.orderDate'), render: (r) => <DateText value={r.orderDate} /> },
        {
          label: t('purchaseOrders.list.expected'),
          render: (r) => <DateText value={r.expectedDeliveryDate} />,
        },
        { label: t('common.currency'), render: (r) => r.currency },
        {
          label: t('purchaseOrders.list.receivedOrdered'),
          num: true,
          render: (r) => `${r.qtyReceived} / ${r.qtyOrdered}`,
        },
      ]}
    />
  );
}
