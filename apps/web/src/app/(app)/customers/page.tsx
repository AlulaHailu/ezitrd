'use client';
// Customers and customer groups (customers.view; changes need customers.manage).
// A group carries a discount %; fixed group prices are set per item on the item page.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { useTaxRates } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, days, errorText, Field, fmtMoney, orUndef, useAction } from '@/lib/ui';
import { t } from '@/lib/i18n';

interface Group {
  id: string;
  name: string;
  discountPct: string;
}
interface Customer {
  id: string;
  name: string;
  customerType: 'wholesale' | 'one_time';
  group: { id: string; name: string } | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  tin: string | null;
  notes: string | null;
  creditLimit: string;
  paymentTermsDays: number;
  withholdsTax: boolean;
  isActive: boolean;
}

const TYPE_LABEL = () =>
  ({ wholesale: t('customers.list.wholesale'), one_time: t('customers.list.oneTime') }) as const;
const EMPTY = {
  name: '',
  customerType: 'wholesale' as Customer['customerType'],
  groupId: '',
  phone: '',
  email: '',
  tin: '',
  address: '',
  creditLimit: '',
  paymentTermsDays: '',
  notes: '',
  withholdsTax: false,
  isActive: true,
};
type Form = typeof EMPTY;
type Run = (a: () => Promise<unknown>, s?: string) => Promise<boolean>;

const toForm = (c: Customer): Form => ({
  name: c.name,
  customerType: c.customerType,
  groupId: c.group?.id ?? '',
  phone: c.phone ?? '',
  email: c.email ?? '',
  tin: c.tin ?? '',
  address: c.address ?? '',
  creditLimit: c.creditLimit,
  paymentTermsDays: String(c.paymentTermsDays),
  notes: c.notes ?? '',
  withholdsTax: c.withholdsTax,
  isActive: c.isActive,
});

export default function CustomersPage() {
  const { can } = useSession();
  const allowed = can('customers.view');
  const manage = can('customers.manage');
  const act = useAction();
  const { setError } = act;
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [inactive, setInactive] = useState(false);
  const [editing, setEditing] = useState<Customer | 'new' | null>(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: '500' });
    if (search) p.set('q', search);
    if (inactive) p.set('includeInactive', 'true');
    const [c, g] = await Promise.all([
      api<{ customers: Customer[] }>(`/api/customers?${p}`),
      api<{ groups: Group[] }>('/api/customer-groups'),
    ]);
    setCustomers(c.customers);
    setGroups(g.groups);
  }, [search, inactive]);

  useEffect(() => {
    if (allowed) load().catch((e) => setError(errorText(e)));
  }, [allowed, load, setError]);

  if (!allowed) return <NoAccess />;

  return (
    <>
      <div className="head">
        <h1>{t('common.customers')}</h1>
        {manage && (
          <button className="btn primary" onClick={() => setEditing('new')}>
            {t('customers.list.newCustomer')}
          </button>
        )}
      </div>
      <Alerts error={act.error} notice={act.notice} />

      {editing && (
        <CustomerForm
          key={editing === 'new' ? 'new' : editing.id}
          customer={editing === 'new' ? null : editing}
          groups={groups}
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
            placeholder={t('customers.list.searchByNamePhoneOr')}
            aria-label={t('customers.list.searchCustomers')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="btn">{t('common.search')}</button>
          <label className="check">
            <input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />
            {t('common.showInactive')}
          </label>
        </form>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('common.name')}</th>
                <th>{t('common.type')}</th>
                <th>{t('customers.list.group')}</th>
                <th>{t('customers.list.phone')}</th>
                <th>{t('customers.list.tin')}</th>
                <th className="num">{t('customers.list.creditLimitEtb')}</th>
                <th className="num">{t('customers.list.termsDays')}</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.id} className={c.isActive ? '' : 'dim'}>
                  <td>
                    {c.name}
                    {!c.isActive && <span className="pill mute"> {t('common.inactive')}</span>}
                    {can('reports.view') && (
                      <>
                        {' '}
                        <a className="link small" href={`/statement?kind=customer&id=${c.id}`}>
                          {t('customers.list.statement')}
                        </a>
                      </>
                    )}
                  </td>
                  <td>{TYPE_LABEL()[c.customerType]}</td>
                  <td>{c.group?.name ?? '—'}</td>
                  <td>{c.phone ?? '—'}</td>
                  <td>{c.tin ?? '—'}</td>
                  <td className="num">{fmtMoney(c.creditLimit)}</td>
                  <td className="num">{c.paymentTermsDays}</td>
                  {manage && (
                    <td>
                      <button className="btn small" onClick={() => setEditing(c)}>
                        {t('common.edit')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
              {customers.length === 0 && (
                <tr>
                  <td colSpan={manage ? 8 : 7} className="muted">
                    {t('customers.list.noCustomers')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Groups groups={groups} manage={manage} run={act.run} onChanged={load} />
    </>
  );
}

function CustomerForm({
  customer,
  groups,
  run,
  onDone,
  onCancel,
}: {
  customer: Customer | null;
  groups: Group[];
  run: Run;
  onDone(): Promise<void>;
  onCancel(): void;
}) {
  const [f, setF] = useState<Form>(customer ? toForm(customer) : EMPTY);
  const tax = useTaxRates();
  const bind = (
    k: 'name' | 'phone' | 'email' | 'tin' | 'address' | 'creditLimit' | 'paymentTermsDays' | 'notes',
  ) => ({
    value: f[k],
    onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = {
      ...f,
      groupId: f.groupId || null,
      creditLimit: orUndef(f.creditLimit),
      paymentTermsDays: days(f.paymentTermsDays),
      // D-123: only while tax is on (otherwise the flag is not shown and stays as it is).
      withholdsTax: tax.taxEnabled ? f.withholdsTax : undefined,
      isActive: customer ? f.isActive : undefined,
    };
    const ok = customer
      ? await run(
          () => api(`/api/customers/${customer.id}`, { method: 'PATCH', body }),
          t('customers.list.customerSaved', { name: f.name.trim() }),
        )
      : await run(
          () => api('/api/customers', { method: 'POST', body }),
          t('customers.list.customerAdded', { name: f.name.trim() }),
        );
    if (ok) await onDone();
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h2 className="h">
        {customer ? t('common.edit2', { name: customer.name }) : t('customers.list.newCustomer')}
      </h2>
      <div className="row">
        <Field label={t('common.name')}>
          <input className="in" required {...bind('name')} />
        </Field>
        <Field label={t('common.type')} grow={false} width={150}>
          <select
            className="in"
            value={f.customerType}
            onChange={(e) => setF({ ...f, customerType: e.target.value as Customer['customerType'] })}
          >
            <option value="wholesale">{t('customers.list.wholesale')}</option>
            <option value="one_time">{t('customers.list.oneTime')}</option>
          </select>
        </Field>
        <Field label={t('customers.list.group')} grow={false} width={180}>
          <select className="in" value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })}>
            <option value="">{t('customers.list.none')}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="row">
        <Field label={t('customers.list.phone')}>
          <input className="in" type="tel" {...bind('phone')} />
        </Field>
        <Field label={t('common.email')}>
          <input className="in" type="email" {...bind('email')} />
        </Field>
        <Field label={t('customers.list.tin')}>
          <input className="in" inputMode="numeric" {...bind('tin')} />
        </Field>
      </div>
      <div className="row">
        <Field label={t('customers.list.address')}>
          <input className="in" {...bind('address')} />
        </Field>
        <Field label={t('customers.list.creditLimitEtb')} grow={false} width={170}>
          <input className="in" inputMode="decimal" placeholder="0.00" {...bind('creditLimit')} />
        </Field>
        <Field label={t('customers.list.paymentTermsDays')} grow={false} width={170}>
          <input className="in" inputMode="numeric" placeholder="0" {...bind('paymentTermsDays')} />
        </Field>
        {tax.taxEnabled && (
          <label className="check">
            <input
              type="checkbox"
              checked={f.withholdsTax}
              onChange={(e) => setF({ ...f, withholdsTax: e.target.checked })}
            />
            {t('customers.list.withholdsTaxFromUs')}
          </label>
        )}
        {customer && (
          <label className="check">
            <input
              type="checkbox"
              checked={f.isActive}
              onChange={(e) => setF({ ...f, isActive: e.target.checked })}
            />
            {t('common.active')}
          </label>
        )}
      </div>
      <Field label={t('customers.list.notes')}>
        <textarea className="in" {...bind('notes')} />
      </Field>
      <div className="row">
        <button className="btn primary">
          {customer ? t('common.save') : t('customers.list.addCustomer')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function Groups({
  groups,
  manage,
  run,
  onChanged,
}: {
  groups: Group[];
  manage: boolean;
  run: Run;
  onChanged(): Promise<void>;
}) {
  const [name, setName] = useState('');
  const [discount, setDiscount] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: '', discountPct: '' });

  async function add(e: FormEvent) {
    e.preventDefault();
    const ok = await run(
      () => api('/api/customer-groups', { method: 'POST', body: { name, discountPct: orUndef(discount) } }),
      t('customers.list.groupAdded', { name: name.trim() }),
    );
    if (ok) {
      setName('');
      setDiscount('');
      await onChanged();
    }
  }

  async function save(id: string) {
    const ok = await run(
      () =>
        api(`/api/customer-groups/${id}`, {
          method: 'PATCH',
          body: { name: edit.name, discountPct: orUndef(edit.discountPct) },
        }),
      t('customers.list.groupSaved'),
    );
    if (ok) {
      setEditId(null);
      await onChanged();
    }
  }

  return (
    <div className="card stack">
      <h2 className="h">{t('customers.list.customerGroups')}</h2>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('customers.list.group')}</th>
              <th className="num">{t('common.discount')}</th>
              {manage && <th />}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) =>
              editId === g.id ? (
                <tr key={g.id}>
                  <td>
                    <input
                      className="in sm"
                      aria-label={t('customers.list.groupName')}
                      value={edit.name}
                      onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                    />
                  </td>
                  <td className="num">
                    <input
                      className="in sm"
                      aria-label={t('common.discount')}
                      inputMode="decimal"
                      style={{ maxWidth: 100 }}
                      value={edit.discountPct}
                      onChange={(e) => setEdit({ ...edit, discountPct: e.target.value })}
                    />
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn small primary" onClick={() => void save(g.id)}>
                      {t('common.save')}
                    </button>{' '}
                    <button className="btn small" onClick={() => setEditId(null)}>
                      {t('common.cancel')}
                    </button>
                  </td>
                </tr>
              ) : (
                <tr key={g.id}>
                  <td>{g.name}</td>
                  <td className="num">{g.discountPct}</td>
                  {manage && (
                    <td>
                      <button
                        className="btn small"
                        onClick={() => {
                          setEditId(g.id);
                          setEdit({ name: g.name, discountPct: g.discountPct });
                        }}
                      >
                        {t('common.edit')}
                      </button>
                    </td>
                  )}
                </tr>
              ),
            )}
            {groups.length === 0 && (
              <tr>
                <td colSpan={manage ? 3 : 2} className="muted">
                  {t('customers.list.noGroups')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {manage && (
        <form className="row" onSubmit={add}>
          <Field label={t('customers.list.newGroup')}>
            <input className="in" required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('common.discount')} grow={false} width={120}>
            <input
              className="in"
              inputMode="decimal"
              placeholder="0"
              value={discount}
              onChange={(e) => setDiscount(e.target.value)}
            />
          </Field>
          <button className="btn">{t('customers.list.addGroup')}</button>
        </form>
      )}
    </div>
  );
}
