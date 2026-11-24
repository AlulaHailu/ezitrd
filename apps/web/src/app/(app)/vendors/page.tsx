'use client';
// Vendors (vendors.view; adding and editing needs vendors.manage). Search covers name, phone and TIN.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Alerts, days, errorText, Field, useAction } from '@/lib/ui';

interface Vendor {
  id: string;
  name: string;
  address: string | null;
  specialty: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  tin: string | null;
  defaultCurrency: string;
  paymentTermsDays: number;
  notes: string | null;
  isActive: boolean;
}

const EMPTY = {
  name: '',
  contactPerson: '',
  phone: '',
  email: '',
  tin: '',
  address: '',
  specialty: '',
  defaultCurrency: 'ETB',
  paymentTermsDays: '',
  notes: '',
  isActive: true,
};
type Form = typeof EMPTY;

const toForm = (v: Vendor): Form => ({
  name: v.name,
  contactPerson: v.contactPerson ?? '',
  phone: v.phone ?? '',
  email: v.email ?? '',
  tin: v.tin ?? '',
  address: v.address ?? '',
  specialty: v.specialty ?? '',
  defaultCurrency: v.defaultCurrency,
  paymentTermsDays: String(v.paymentTermsDays),
  notes: v.notes ?? '',
  isActive: v.isActive,
});

export default function VendorsPage() {
  const { can } = useSession();
  const allowed = can('vendors.view');
  const manage = can('vendors.manage');
  const act = useAction();
  const { setError } = act;
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [inactive, setInactive] = useState(false);
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: '500' });
    if (search) p.set('q', search);
    if (inactive) p.set('includeInactive', 'true');
    setVendors((await api<{ vendors: Vendor[] }>(`/api/vendors?${p}`)).vendors);
  }, [search, inactive]);

  useEffect(() => {
    if (allowed) load().catch((e) => setError(errorText(e)));
  }, [allowed, load, setError]);

  if (!allowed) return <NoAccess />;

  return (
    <>
      <div className="head">
        <h1>Vendors</h1>
        {manage && (
          <button className="btn primary" onClick={() => setEditing('new')}>
            New vendor
          </button>
        )}
      </div>
      <Alerts error={act.error} notice={act.notice} />

      {editing && (
        <VendorForm
          key={editing === 'new' ? 'new' : editing.id}
          vendor={editing === 'new' ? null : editing}
          run={act.run}
          onDone={async () => {
            setEditing(null);
            await load();
          }}
          onCancel={() => setEditing(null)}
        />
      )}

      <div className="card stack">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <input
            className="in grow"
            placeholder="Search by name, phone or TIN"
            aria-label="Search vendors"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="btn">Search</button>
          <label className="check">
            <input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />
            Show inactive
          </label>
        </form>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Name</th>
                <th>Contact</th>
                <th>Phone</th>
                <th>TIN</th>
                <th>Currency</th>
                <th className="num">Terms (days)</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {vendors.map((v) => (
                <tr key={v.id} className={v.isActive ? '' : 'dim'}>
                  <td>
                    {v.name}
                    {!v.isActive && <span className="pill mute"> inactive</span>}
                    {can('reports.view') && (
                      <>
                        {' '}
                        <a className="link small" href={`/statement?kind=vendor&id=${v.id}`}>
                          Statement
                        </a>
                      </>
                    )}
                    {v.specialty && <div className="muted">{v.specialty}</div>}
                  </td>
                  <td>{v.contactPerson ?? '—'}</td>
                  <td>{v.phone ?? '—'}</td>
                  <td>{v.tin ?? '—'}</td>
                  <td>{v.defaultCurrency}</td>
                  <td className="num">{v.paymentTermsDays}</td>
                  {manage && (
                    <td>
                      <button className="btn small" onClick={() => setEditing(v)}>
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
              {vendors.length === 0 && (
                <tr>
                  <td colSpan={manage ? 7 : 6} className="muted">
                    No vendors.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function VendorForm({
  vendor,
  run,
  onDone,
  onCancel,
}: {
  vendor: Vendor | null;
  run: (a: () => Promise<unknown>, s?: string) => Promise<boolean>;
  onDone(): Promise<void>;
  onCancel(): void;
}) {
  const [f, setF] = useState<Form>(vendor ? toForm(vendor) : EMPTY);
  const bind = (k: Exclude<keyof Form, 'isActive'>) => ({
    value: f[k],
    onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = {
      ...f,
      defaultCurrency: f.defaultCurrency.trim().toUpperCase(),
      paymentTermsDays: days(f.paymentTermsDays),
      isActive: vendor ? f.isActive : undefined, // new vendors are active
    };
    const ok = vendor
      ? await run(
          () => api(`/api/vendors/${vendor.id}`, { method: 'PATCH', body }),
          `Vendor "${f.name.trim()}" saved.`,
        )
      : await run(() => api('/api/vendors', { method: 'POST', body }), `Vendor "${f.name.trim()}" added.`);
    if (ok) await onDone();
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h2 className="h">{vendor ? `Edit ${vendor.name}` : 'New vendor'}</h2>
      <div className="row">
        <Field label="Name">
          <input className="in" required {...bind('name')} />
        </Field>
        <Field label="Contact person">
          <input className="in" {...bind('contactPerson')} />
        </Field>
      </div>
      <div className="row">
        <Field label="Phone">
          <input className="in" type="tel" {...bind('phone')} />
        </Field>
        <Field label="Email">
          <input className="in" type="email" {...bind('email')} />
        </Field>
        <Field label="TIN">
          <input className="in" {...bind('tin')} />
        </Field>
      </div>
      <div className="row">
        <Field label="Address">
          <input className="in" {...bind('address')} />
        </Field>
        <Field label="What they supply">
          <input className="in" {...bind('specialty')} />
        </Field>
      </div>
      <div className="row">
        <Field label="Currency" grow={false} width={110}>
          <input className="in" maxLength={3} {...bind('defaultCurrency')} />
        </Field>
        <Field label="Payment terms (days)" grow={false} width={170}>
          <input className="in" inputMode="numeric" placeholder="0" {...bind('paymentTermsDays')} />
        </Field>
        {vendor && (
          <label className="check">
            <input
              type="checkbox"
              checked={f.isActive}
              onChange={(e) => setF({ ...f, isActive: e.target.checked })}
            />
            Active
          </label>
        )}
      </div>
      <Field label="Notes">
        <textarea className="in" {...bind('notes')} />
      </Field>
      <div className="row">
        <button className="btn primary">{vendor ? 'Save' : 'Add vendor'}</button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
