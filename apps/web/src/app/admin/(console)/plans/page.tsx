'use client';
// Plans (D-153 step 5): prices (new payments only) and the platform tax defaults copied into a business when it turns tax on.
import { useState } from 'react';
import { FormDialog } from '@/lib/admin-dialog';
import { ErrorNote, fmtEtb, useAdminData } from '@/lib/admin-ui';

interface Plan {
  code: string;
  name: string;
  priceMonthly: string;
  priceYearly: string | null;
  active: boolean;
  businesses: number;
}
interface Tax {
  kind: string;
  name: string;
  ratePct: string;
}
interface Data {
  plans: Plan[];
  taxDefaults: Tax[];
}

export default function PlansPage() {
  const { data, error, reload } = useAdminData<Data>('/api/admin/plans');
  const [dlg, setDlg] = useState<{ plan: Plan } | { tax: Tax } | null>(null);
  const done = () => {
    setDlg(null);
    reload();
  };
  return (
    <>
      <h1>Plans</h1>
      <ErrorNote error={error} />
      {data && (
        <>
          <div className="adm-section">
            <h2>Plans and prices (ETB, without VAT)</h2>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Plan</th>
                  <th className="num">Monthly</th>
                  <th className="num">Yearly</th>
                  <th className="num">Paying businesses</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.plans.map((p) => (
                  <tr key={p.code}>
                    <td>{p.name}</td>
                    <td className="num">{fmtEtb(p.priceMonthly)}</td>
                    <td className="num">{p.priceYearly ? fmtEtb(p.priceYearly) : '—'}</td>
                    <td className="num">{p.businesses}</td>
                    <td>{p.active ? 'On sale' : 'Hidden'}</td>
                    <td>
                      <button className="btn small" onClick={() => setDlg({ plan: p })}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted" style={{ fontSize: 12 }}>
              A new price applies to payments recorded after the change. Payments already recorded keep what
              was paid. Limits per plan (users, stores, items) are not decided yet.
            </p>
          </div>
          <div className="adm-section">
            <h2>Tax rates given to a business when it turns tax on</h2>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Tax</th>
                  <th className="num">Rate %</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.taxDefaults.map((t) => (
                  <tr key={t.kind}>
                    <td>{t.name}</td>
                    <td className="num">{t.ratePct}</td>
                    <td>
                      <button className="btn small" onClick={() => setDlg({ tax: t })}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted" style={{ fontSize: 12 }}>
              Businesses that already turned tax on keep their own rates.
            </p>
          </div>
        </>
      )}
      {dlg && 'plan' in dlg && (
        <FormDialog
          title={`Edit ${dlg.plan.name}`}
          submitLabel="Save"
          fields={[
            {
              name: 'priceMonthly',
              label: 'Monthly price (ETB)',
              value: dlg.plan.priceMonthly,
              required: true,
            },
            {
              name: 'priceYearly',
              label: 'Yearly price (ETB, empty = none)',
              value: dlg.plan.priceYearly ?? '',
            },
            {
              name: 'active',
              label: 'On sale',
              type: 'select',
              value: dlg.plan.active ? 'yes' : 'no',
              options: [
                { value: 'yes', label: 'Yes' },
                { value: 'no', label: 'Hidden' },
              ],
            },
          ]}
          action={{
            path: `/api/admin/plans/${dlg.plan.code}`,
            body: (v) => ({
              priceMonthly: v.priceMonthly!.trim(),
              priceYearly: v.priceYearly!.trim() || null,
              active: v.active === 'yes',
            }),
          }}
          onClose={() => setDlg(null)}
          onDone={done}
        />
      )}
      {dlg && 'tax' in dlg && (
        <FormDialog
          title={`Edit ${dlg.tax.name}`}
          submitLabel="Save"
          fields={[{ name: 'ratePct', label: 'Rate (%)', value: dlg.tax.ratePct, required: true }]}
          action={{
            path: `/api/admin/tax-defaults/${dlg.tax.kind}`,
            body: (v) => ({ ratePct: v.ratePct!.trim() }),
          }}
          onClose={() => setDlg(null)}
          onDone={done}
        />
      )}
    </>
  );
}
