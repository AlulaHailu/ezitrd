'use client';
// Overview (D-153 step 3): tiles, "needs attention", income per month (owner), signup funnel.
import Link from 'next/link';
import { useState } from 'react';
import { ErrorNote, fmtEtb, useAdminData } from '@/lib/admin-ui';

interface Attention {
  kind: string;
  tenantId: string | null;
  signupId: string | null;
  title: string;
  detail: string;
  action: string;
}
interface Overview {
  tiles: {
    mrr: string | null;
    collectedThisMonth: string | null;
    collectedLastMonth: string | null;
    payingBusinesses: number;
    trials: number;
    trialsEndingSoon: number;
    readOnlyOrOverdue: number;
    newBusinesses7d: number;
  };
  income: { month: string; amount: string }[] | null;
  funnel: { started: number; confirmed: number; signedIn: number; firstSale: number; paid: number };
  attention: Attention[];
}

function Tile({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="adm-tile">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

function IncomeChart({ rows }: { rows: { month: string; amount: string }[] }) {
  const [asTable, setAsTable] = useState(false);
  // Bar heights are drawing only; the figures shown are the exact strings from the server.
  const max = Math.max(1, ...rows.map((r) => Number(r.amount)));
  return (
    <div className="adm-section">
      <h2>
        Income per month (ETB){' '}
        <button className="btn small" style={{ marginLeft: 8 }} onClick={() => setAsTable(!asTable)}>
          {asTable ? 'Show as chart' : 'Show as table'}
        </button>
      </h2>
      {asTable ? (
        <table className="adm-table">
          <thead>
            <tr>
              <th>Month</th>
              <th className="num">Collected</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.month}>
                <td>{r.month}</td>
                <td className="num">{fmtEtb(r.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="adm-bars" role="img" aria-label="Income per month">
          {rows.map((r) => (
            <div className="col" key={r.month} title={`${r.month}: ${fmtEtb(r.amount)} ETB`}>
              <div className="bar" style={{ height: `${(Number(r.amount) / max) * 100}%` }} />
              {r.month.slice(5)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ConsoleOverview() {
  const { data, error, loading } = useAdminData<Overview>('/api/admin/overview');
  return (
    <>
      <h1>Overview</h1>
      <ErrorNote error={error} />
      {loading && !data && <p className="muted">Loading…</p>}
      {data && (
        <>
          <div className="adm-tiles">
            {data.tiles.mrr !== null && (
              <Tile label="Monthly recurring income" value={`${fmtEtb(data.tiles.mrr)} ETB`} />
            )}
            {data.tiles.collectedThisMonth !== null && (
              <Tile
                label="Collected this month"
                value={`${fmtEtb(data.tiles.collectedThisMonth)} ETB`}
                sub={`last month ${fmtEtb(data.tiles.collectedLastMonth)} ETB`}
              />
            )}
            <Tile label="Paying businesses" value={data.tiles.payingBusinesses} />
            <Tile
              label="On trial"
              value={data.tiles.trials}
              sub={`${data.tiles.trialsEndingSoon} end within 7 days`}
            />
            <Tile label="Grace or read-only" value={data.tiles.readOnlyOrOverdue} />
            <Tile label="New businesses (7 days)" value={data.tiles.newBusinesses7d} />
          </div>

          <div className="adm-section" data-testid="attention">
            <h2>Needs attention</h2>
            {data.attention.length === 0 ? (
              <p className="muted">Nothing needs attention.</p>
            ) : (
              <ul className="adm-attn">
                {data.attention.map((a, i) => (
                  <li key={`${a.kind}-${a.tenantId ?? a.signupId ?? i}`}>
                    <div>
                      {a.title}
                      <div className="detail">{a.detail}</div>
                    </div>
                    {a.tenantId ? (
                      <Link className="btn small" href={`/admin/businesses/${a.tenantId}`}>
                        Open
                      </Link>
                    ) : a.kind === 'system' ? (
                      <Link className="btn small" href="/admin/system">
                        System
                      </Link>
                    ) : (
                      <Link className="btn small" href="/admin/signups">
                        Signups
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {data.income && <IncomeChart rows={data.income} />}

          <div className="adm-section">
            <h2>Signup funnel, last 30 days</h2>
            <div className="adm-funnel">
              {(
                [
                  ['Started', data.funnel.started],
                  ['Email confirmed', data.funnel.confirmed],
                  ['Signed in', data.funnel.signedIn],
                  ['First sale posted', data.funnel.firstSale],
                  ['Paid', data.funnel.paid],
                ] as const
              ).map(([l, n]) => (
                <div key={l}>
                  <div className="n">{n}</div>
                  <div className="l">{l}</div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </>
  );
}
