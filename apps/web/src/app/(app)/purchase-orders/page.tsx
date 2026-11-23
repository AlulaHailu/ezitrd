'use client';
// Purchase orders (orders.view; creating and editing needs orders.manage). Orders never move stock.
import { DocListPage, type Named } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { DateText } from '@/lib/dates';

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
      title="Purchase orders"
      permission={can('orders.view')}
      createPermission={can('orders.manage')}
      base="/purchase-orders"
      api="/api/purchase-orders"
      pick={(b) => (b as { orders: Row[] }).orders}
      statuses={['draft', 'sent', 'partially_received', 'received', 'closed', 'cancelled']}
      newLabel="New order"
      columns={[
        { label: 'Vendor', render: (r) => r.vendor.name },
        { label: 'Order date', render: (r) => <DateText value={r.orderDate} /> },
        { label: 'Expected', render: (r) => <DateText value={r.expectedDeliveryDate} /> },
        { label: 'Currency', render: (r) => r.currency },
        { label: 'Received / ordered', num: true, render: (r) => `${r.qtyReceived} / ${r.qtyOrdered}` },
      ]}
    />
  );
}
