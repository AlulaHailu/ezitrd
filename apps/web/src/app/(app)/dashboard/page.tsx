'use client';
// Dashboard (dashboard.view, D-51): the server sends only the widgets this user's permissions allow, so a
// storekeeper sees stock and deliveries, a seller cash to collect and stock, a manager everything. Cost, margin
// and stock value need reports.cost_margin. Sales this month = posted sales without tax, returns not deducted.
import { useEffect, useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { DateText } from '@/lib/dates';
import { useSession } from '@/lib/session';
import { Alerts, errorText, fmtDec, fmtMoney } from '@/lib/ui';

interface Dashboard {
  cashToCollect?: {
    total: string;
    overdue: string;
    customers: number;
    overdueCustomers: number;
    top: { id: string; name: string; total: string; overdue: string }[];
  };
  payablesDue?: { days: number; total: string; overdue: string; vendors: number };
  salesThisMonth?: { from: string; to: string; total: string; count: number };
  grossMargin?: { revenue: string; cost: string; margin: string; pct: string | null };
  stockAlerts?: {
    outOfStock: number;
    belowMinimum: number;
    rows: {
      item: { id: string; sku: string; name: string };
      store: { id: string; name: string };
      onHand: string;
      minQty: string | null;
    }[];
  };
  fastMovers?: { rows: { item: { id: string; name: string }; netQty: string }[] };
  deliveries?: {
    count: number;
    rows: {
      id: string;
      number: string;
      vendor: string;
      expected: string | null;
      ordered: string;
      received: string;
      overdue: boolean;
    }[];
  };
  stockValue?: string;
}

function Kpi({ label, value, note, href }: { label: string; value: string; note?: string; href?: string }) {
  return (
    <div className="card kpi">
      <div className="lbl">{label}</div>
      <div className="v">{href ? <a href={href}>{value}</a> : value}</div>
      {note && <div className="muted small">{note}</div>}
    </div>
  );
}

export default function DashboardPage() {
  const { session, can } = useSession();
  const [d, setD] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const allowed = can('dashboard.view');

  useEffect(() => {
    if (!allowed) return;
    api<Dashboard>('/api/dashboard')
      .then(setD)
      .catch((e) => setError(errorText(e)));
  }, [allowed]);

  if (!allowed) return <NoAccess />;
  const empty = d && Object.keys(d).length === 0;
  return (
    <div className="stack">
      <div className="head">
        <h1>Dashboard</h1>
        <span className="muted">Welcome, {session?.user.fullName}.</span>
      </div>
      <Alerts error={error} notice="" />
      {!d && !error && <p className="muted">Loading…</p>}
      {empty && (
        <div className="card muted">Your role has no dashboard widgets. Use the menu on the left.</div>
      )}

      {d && !empty && (
        <div className="kpis">
          {d.cashToCollect && (
            <Kpi
              label="Cash to collect (ETB)"
              value={fmtMoney(d.cashToCollect.total)}
              note={`${fmtMoney(d.cashToCollect.overdue)} overdue · ${d.cashToCollect.overdueCustomers} of ${d.cashToCollect.customers} customers late`}
            />
          )}
          {d.payablesDue && (
            <Kpi
              label={`Payables due in ${d.payablesDue.days} days (ETB)`}
              value={fmtMoney(d.payablesDue.total)}
              note={`${fmtMoney(d.payablesDue.overdue)} overdue · ${d.payablesDue.vendors} vendor${d.payablesDue.vendors === 1 ? '' : 's'}`}
              href={can('reports.view') ? '/payables' : undefined}
            />
          )}
          {d.salesThisMonth && (
            <Kpi
              label="Sales this month (ETB)"
              value={fmtMoney(d.salesThisMonth.total)}
              note={`${d.salesThisMonth.count} sale${d.salesThisMonth.count === 1 ? '' : 's'}, without tax`}
              href="/sales"
            />
          )}
          {d.grossMargin && (
            <Kpi
              label="Gross margin this month"
              value={d.grossMargin.pct === null ? '—' : `${d.grossMargin.pct} %`}
              note={`${fmtMoney(d.grossMargin.margin)} ETB on FIFO cost`}
            />
          )}
          {d.stockValue !== undefined && (
            <Kpi
              label="Stock value (ETB)"
              value={fmtMoney(d.stockValue)}
              note="At FIFO batch cost"
              href="/stock"
            />
          )}
        </div>
      )}

      {d?.cashToCollect && d.cashToCollect.top.length > 0 && (
        <div className="card">
          <div className="head">
            <h2 className="h">Cash to collect by customer</h2>
            {can('reports.view') && (
              <a className="link" href="/receivables">
                Receivables
              </a>
            )}
          </div>
          <table className="tbl">
            <thead>
              <tr>
                <th>Customer</th>
                <th className="num">Owed (ETB)</th>
                <th className="num">Overdue (ETB)</th>
              </tr>
            </thead>
            <tbody>
              {d.cashToCollect.top.map((r) => (
                <tr key={r.id}>
                  <td>
                    {can('reports.view') ? (
                      <a className="link" href={`/statement?kind=customer&id=${r.id}`}>
                        {r.name}
                      </a>
                    ) : (
                      r.name
                    )}
                  </td>
                  <td className="num">{fmtMoney(r.total)}</td>
                  <td className="num">{r.overdue === '0.00' ? '—' : fmtMoney(r.overdue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {d?.stockAlerts && (
        <div className="card">
          <div className="head">
            <h2 className="h">
              Stock alerts: {d.stockAlerts.outOfStock} out of stock, {d.stockAlerts.belowMinimum} below
              minimum
            </h2>
            <a className="link" href="/stock">
              Stock
            </a>
          </div>
          {d.stockAlerts.rows.length === 0 ? (
            <p className="muted">No stock alerts.</p>
          ) : (
            <table className="tbl">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Store</th>
                  <th className="num">On hand</th>
                  <th className="num">Minimum</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {d.stockAlerts.rows.map((r) => {
                  const out = /^0(\.0+)?$/.test(r.onHand);
                  return (
                    <tr key={`${r.item.id}-${r.store.id}`}>
                      <td>{r.item.name}</td>
                      <td>{r.store.name}</td>
                      <td className="num">{fmtDec(r.onHand)}</td>
                      <td className="num">{r.minQty === null ? '—' : fmtDec(r.minQty)}</td>
                      <td>
                        <span className={`pill ${out ? 'bad' : 'warn'}`}>
                          {out ? 'Out of stock' : 'Low stock'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      <div className="kpis wide">
        {d?.fastMovers && (
          <div className="card">
            <div className="head">
              <h2 className="h">Fast movers, last 30 days</h2>
              <a className="link" href="/reports">
                Reports
              </a>
            </div>
            {d.fastMovers.rows.length === 0 ? (
              <p className="muted">No sales in the last 30 days.</p>
            ) : (
              <table className="tbl">
                <tbody>
                  {d.fastMovers.rows.map((r) => (
                    <tr key={r.item.id}>
                      <td>{r.item.name}</td>
                      <td className="num">{fmtDec(r.netQty)} units</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        {d?.deliveries && (
          <div className="card">
            <div className="head">
              <h2 className="h">Deliveries waiting ({d.deliveries.count})</h2>
              <a className="link" href="/purchase-orders">
                Orders
              </a>
            </div>
            {d.deliveries.rows.length === 0 ? (
              <p className="muted">No open orders.</p>
            ) : (
              <table className="tbl">
                <tbody>
                  {d.deliveries.rows.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <a className="link" href={`/purchase-orders/${o.id}`}>
                          {o.number}
                        </a>
                        <div className="muted small">{o.vendor}</div>
                      </td>
                      <td className="num">
                        {fmtDec(o.received)} of {fmtDec(o.ordered)} received
                      </td>
                      <td>
                        {o.expected ? <DateText value={o.expected} /> : '—'}
                        {o.overdue && <span className="pill bad"> late</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
