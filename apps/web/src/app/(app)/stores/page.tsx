'use client';
// Stores (stores.view; changes need stores.manage) and units of measure (items.view; changes need items.manage).
// The "responsible person" list needs users.manage to load; without it the field shows the current value only.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, useAction } from '@/lib/ui';
import { t } from '@/lib/i18n';

interface Store {
  id: string;
  code: string;
  name: string;
  location: string | null;
  responsibleUser: { id: string; fullName: string } | null;
  isActive: boolean;
}
interface Unit {
  id: string;
  code: string;
  name: string;
}
interface UserRow {
  id: string;
  fullName: string;
  isActive: boolean;
}
type Run = (a: () => Promise<unknown>, s?: string) => Promise<boolean>;

export default function StoresPage() {
  const { can } = useSession();
  const seeStores = can('stores.view');
  const seeUnits = can('items.view');
  const act = useAction();
  if (!seeStores && !seeUnits) return <NoAccess />;
  return (
    <>
      <h1>{t('common.storesAndUnits')}</h1>
      <Alerts error={act.error} notice={act.notice} />
      {seeStores && <Stores run={act.run} setError={act.setError} />}
      {seeUnits && <Units run={act.run} setError={act.setError} />}
    </>
  );
}

function Stores({ run, setError }: { run: Run; setError(s: string): void }) {
  const { can } = useSession();
  const manage = can('stores.manage');
  const canUsers = can('users.manage');
  const [stores, setStores] = useState<Store[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [inactive, setInactive] = useState(false);
  const [editing, setEditing] = useState<Store | 'new' | null>(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: '500' });
    if (inactive) p.set('includeInactive', 'true');
    setStores((await api<{ stores: Store[] }>(`/api/stores?${p}`)).stores);
  }, [inactive]);

  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, [load, setError]);
  useEffect(() => {
    if (manage && canUsers)
      api<{ users: UserRow[] }>('/api/users')
        .then((r) => setUsers(r.users.filter((u) => u.isActive)))
        .catch((e) => setError(errorText(e)));
  }, [manage, canUsers, setError]);

  return (
    <>
      {editing && (
        <StoreForm
          key={editing === 'new' ? 'new' : editing.id}
          store={editing === 'new' ? null : editing}
          users={canUsers ? users : null}
          run={run}
          onDone={async () => {
            setEditing(null);
            await load();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      <div className="card stack">
        <div className="head">
          <h2 className="h" style={{ margin: 0 }}>
            {t('stores.list.stores')}
          </h2>
          <div className="row" style={{ alignItems: 'center' }}>
            <label className="check">
              <input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />
              {t('common.showInactive')}
            </label>
            {manage && (
              <button className="btn primary" onClick={() => setEditing('new')}>
                {t('stores.list.newStore')}
              </button>
            )}
          </div>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('stores.list.code')}</th>
                <th>{t('common.name')}</th>
                <th>{t('stores.list.location')}</th>
                <th>{t('stores.list.responsible')}</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {stores.map((s) => (
                <tr key={s.id} className={s.isActive ? '' : 'dim'}>
                  <td>{s.code}</td>
                  <td>
                    {s.name}
                    {!s.isActive && <span className="pill mute"> {t('common.inactive')}</span>}
                  </td>
                  <td>{s.location ?? '—'}</td>
                  <td>{s.responsibleUser?.fullName ?? '—'}</td>
                  {manage && (
                    <td>
                      <button className="btn small" onClick={() => setEditing(s)}>
                        {t('common.edit')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
              {stores.length === 0 && (
                <tr>
                  <td colSpan={manage ? 5 : 4} className="muted">
                    {t('stores.list.noStores')}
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

function StoreForm({
  store,
  users,
  run,
  onDone,
  onCancel,
}: {
  store: Store | null;
  users: UserRow[] | null;
  run: Run;
  onDone(): Promise<void>;
  onCancel(): void;
}) {
  const [f, setF] = useState({
    code: store?.code ?? '',
    name: store?.name ?? '',
    location: store?.location ?? '',
    responsibleUserId: store?.responsibleUser?.id ?? '',
    isActive: store?.isActive ?? true,
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = {
      code: f.code,
      name: f.name,
      location: f.location,
      // Only sent when the user list could be loaded; otherwise the server keeps the current person.
      responsibleUserId: users ? f.responsibleUserId || null : undefined,
      isActive: store ? f.isActive : undefined,
    };
    const ok = store
      ? await run(
          () => api(`/api/stores/${store.id}`, { method: 'PATCH', body }),
          t('stores.list.storeSaved', { name: f.name.trim() }),
        )
      : await run(
          () => api('/api/stores', { method: 'POST', body }),
          t('stores.list.storeAdded', { name: f.name.trim() }),
        );
    if (ok) await onDone();
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h2 className="h">{store ? t('common.edit2', { name: store.name }) : t('stores.list.newStore')}</h2>
      <div className="row">
        <Field label={t('stores.list.code')} grow={false} width={130}>
          <input
            className="in"
            required
            value={f.code}
            onChange={(e) => setF({ ...f, code: e.target.value })}
          />
        </Field>
        <Field label={t('common.name')}>
          <input
            className="in"
            required
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
          />
        </Field>
        <Field label={t('stores.list.location')}>
          <input
            className="in"
            value={f.location}
            onChange={(e) => setF({ ...f, location: e.target.value })}
          />
        </Field>
      </div>
      <div className="row">
        <Field label={t('stores.list.responsiblePerson')} grow={false} width={240}>
          {users ? (
            <select
              className="in"
              value={f.responsibleUserId}
              onChange={(e) => setF({ ...f, responsibleUserId: e.target.value })}
            >
              <option value="">{t('stores.list.nobody')}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.fullName}
                </option>
              ))}
            </select>
          ) : (
            <input className="in" disabled value={store?.responsibleUser?.fullName ?? '—'} />
          )}
        </Field>
        {store && (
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
      <div className="row">
        <button className="btn primary">{store ? t('common.save') : t('stores.list.addStore')}</button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function Units({ run, setError }: { run: Run; setError(s: string): void }) {
  const { can } = useSession();
  const manage = can('items.manage');
  const [units, setUnits] = useState<Unit[]>([]);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ code: '', name: '' });

  const load = useCallback(async () => {
    setUnits((await api<{ units: Unit[] }>('/api/units')).units);
  }, []);
  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, [load, setError]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (
      await run(
        () => api('/api/units', { method: 'POST', body: { code, name } }),
        t('stores.list.unitAdded', { code: code.trim() }),
      )
    ) {
      setCode('');
      setName('');
      await load();
    }
  }

  async function save(id: string) {
    if (
      await run(() => api(`/api/units/${id}`, { method: 'PATCH', body: edit }), t('stores.list.unitSaved'))
    ) {
      setEditId(null);
      await load();
    }
  }

  return (
    <div className="card stack">
      <h2 className="h">{t('stores.list.unitsOfMeasure')}</h2>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('stores.list.code')}</th>
              <th>{t('common.name')}</th>
              {manage && <th />}
            </tr>
          </thead>
          <tbody>
            {units.map((u) =>
              editId === u.id ? (
                <tr key={u.id}>
                  <td>
                    <input
                      className="in sm"
                      aria-label={t('stores.list.code')}
                      value={edit.code}
                      onChange={(e) => setEdit({ ...edit, code: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      className="in sm"
                      aria-label={t('common.name')}
                      value={edit.name}
                      onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                    />
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn small primary" onClick={() => void save(u.id)}>
                      {t('common.save')}
                    </button>{' '}
                    <button className="btn small" onClick={() => setEditId(null)}>
                      {t('common.cancel')}
                    </button>
                  </td>
                </tr>
              ) : (
                <tr key={u.id}>
                  <td>{u.code}</td>
                  <td>{u.name}</td>
                  {manage && (
                    <td>
                      <button
                        className="btn small"
                        onClick={() => {
                          setEditId(u.id);
                          setEdit({ code: u.code, name: u.name });
                        }}
                      >
                        {t('common.edit')}
                      </button>
                    </td>
                  )}
                </tr>
              ),
            )}
            {units.length === 0 && (
              <tr>
                <td colSpan={manage ? 3 : 2} className="muted">
                  {t('stores.list.noUnits')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {manage && (
        <form className="row" onSubmit={add}>
          <Field label={t('stores.list.code')} grow={false} width={130}>
            <input
              className="in"
              required
              placeholder={t('stores.list.pcs')}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <Field label={t('common.name')}>
            <input
              className="in"
              required
              placeholder={t('stores.list.pieces')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <button className="btn">{t('stores.list.addUnit')}</button>
        </form>
      )}
    </div>
  );
}
