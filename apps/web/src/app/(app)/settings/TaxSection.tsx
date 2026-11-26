'use client';
// Settings → Tax (settings.manage). Tax is OFF by default (D-42). Turning it on adds the default rates
// VAT 15% and Withholding 3% for each kind the business has no rate of yet (D-126); the business may change,
// deactivate or add rates. Turning tax off keeps the rates and the items' tax choices; they are ignored.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Alerts, errorText, Field, fmtDec, trimDec, useAction } from '@/lib/ui';
import { useConfirm } from '@/lib/confirm';

interface Rate {
  id: string;
  kind: 'vat' | 'withholding' | 'other';
  name: string;
  ratePct: string;
  isActive: boolean;
}
const KIND_LABEL = { vat: 'VAT', withholding: 'Withholding', other: 'Other' } as const;

export function TaxSection() {
  const ask = useConfirm();
  const act = useAction();
  const { setError } = act;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [rates, setRates] = useState<Rate[]>([]);
  const [form, setForm] = useState({ kind: 'vat' as Rate['kind'], name: '', ratePct: '' });
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: '', ratePct: '' });
  // D-123: withholding settings (only shown while tax is on).
  const [agent, setAgent] = useState(false);
  const [threshold, setThreshold] = useState('');

  const load = useCallback(async () => {
    const r = await api<{
      taxEnabled: boolean;
      rates: Rate[];
      withholdingAgent?: boolean;
      withholdingGoodsThreshold?: string | null;
    }>('/api/tax-rates');
    setEnabled(r.taxEnabled);
    setRates(r.rates);
    setAgent(r.withholdingAgent ?? false);
    setThreshold(r.withholdingGoodsThreshold ? trimDec(r.withholdingGoodsThreshold) : '');
  }, []);

  async function saveWithholding(e: FormEvent) {
    e.preventDefault();
    const body = { withholdingAgent: agent, withholdingGoodsThreshold: threshold.trim() || null };
    if (
      await act.run(() => api('/api/settings/tax', { method: 'PATCH', body }), 'Withholding settings saved.')
    )
      await load();
  }
  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, [load, setError]);

  async function toggle() {
    const next = !enabled;
    const ok = await ask(
      next
        ? {
            title: 'Turn tax on?',
            message: 'Tax fields will appear on items, sales and purchases.',
            confirmLabel: 'Yes, turn tax on',
          }
        : {
            title: 'Turn tax off?',
            message: 'Tax fields disappear everywhere. Rates and item settings are kept for later.',
            confirmLabel: 'Yes, turn tax off',
          },
    );
    if (!ok) return;
    let added: { name: string }[] = [];
    const done = await act.run(async () => {
      const r = await api<{ addedRates: { name: string }[] }>('/api/settings/tax', {
        method: 'PATCH',
        body: { taxEnabled: next },
      });
      added = r.addedRates;
    });
    if (!done) return;
    act.setNotice(
      !next
        ? 'Tax turned off.'
        : added.length > 0
          ? `Tax turned on. Default rates added: ${added.map((r) => r.name).join(', ')}. Change them below if they differ for your business.`
          : 'Tax turned on.',
    );
    await load();
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (
      await act.run(
        () => api('/api/tax-rates', { method: 'POST', body: form }),
        `Rate "${form.name.trim()}" added.`,
      )
    ) {
      setForm({ ...form, name: '', ratePct: '' });
      await load();
    }
  }

  async function patch(id: string, body: object, success: string) {
    if (await act.run(() => api(`/api/tax-rates/${id}`, { method: 'PATCH', body }), success)) {
      setEditId(null);
      await load();
    }
  }

  if (enabled === null) return null;

  return (
    <div className="card stack">
      <h2 className="h">Tax</h2>
      <Alerts error={act.error} notice={act.notice} />
      <div className="row" style={{ alignItems: 'center' }}>
        <span>
          Tax is <strong>{enabled ? 'on' : 'off'}</strong>.
        </span>
        <button className="btn small" disabled={act.busy} onClick={() => void toggle()}>
          {enabled ? 'Turn tax off' : 'Turn tax on'}
        </button>
      </div>
      {!enabled ? (
        <p className="muted" style={{ margin: 0 }}>
          While tax is off, no tax fields, columns or menus are shown anywhere.
        </p>
      ) : (
        <>
          <p className="muted" style={{ margin: 0 }}>
            When tax is turned on, EziTrd adds its default VAT and withholding rates. Change, deactivate or
            add rates so they match your business; check them with your accountant.
          </p>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Name</th>
                  <th className="num">Rate %</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rates.map((r) =>
                  editId === r.id ? (
                    <tr key={r.id}>
                      <td>{KIND_LABEL[r.kind]}</td>
                      <td>
                        <input
                          className="in sm"
                          aria-label="Name"
                          value={edit.name}
                          onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                        />
                      </td>
                      <td className="num">
                        <input
                          className="in sm"
                          aria-label="Rate %"
                          inputMode="decimal"
                          style={{ maxWidth: 100 }}
                          value={edit.ratePct}
                          onChange={(e) => setEdit({ ...edit, ratePct: e.target.value })}
                        />
                      </td>
                      <td />
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          className="btn small primary"
                          onClick={() => void patch(r.id, edit, 'Rate saved.')}
                        >
                          Save
                        </button>{' '}
                        <button className="btn small" onClick={() => setEditId(null)}>
                          Cancel
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={r.id} className={r.isActive ? '' : 'dim'}>
                      <td>{KIND_LABEL[r.kind]}</td>
                      <td>{r.name}</td>
                      <td className="num">{fmtDec(r.ratePct)}</td>
                      <td>
                        <span className={`pill ${r.isActive ? 'ok' : 'mute'}`}>
                          {r.isActive ? 'active' : 'inactive'}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          className="btn small"
                          onClick={() => {
                            setEditId(r.id);
                            setEdit({ name: r.name, ratePct: trimDec(r.ratePct) });
                          }}
                        >
                          Edit
                        </button>{' '}
                        <button
                          className="btn small"
                          onClick={() =>
                            void patch(
                              r.id,
                              { isActive: !r.isActive },
                              r.isActive ? 'Rate deactivated.' : 'Rate reactivated.',
                            )
                          }
                        >
                          {r.isActive ? 'Deactivate' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  ),
                )}
                {rates.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      No rates yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <form className="row" onSubmit={add}>
            <Field label="Kind" grow={false} width={150}>
              <select
                className="in"
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as Rate['kind'] })}
              >
                <option value="vat">VAT</option>
                <option value="withholding">Withholding</option>
                <option value="other">Other</option>
              </select>
            </Field>
            <Field label="Name">
              <input
                className="in"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Rate %" grow={false} width={110}>
              <input
                className="in"
                required
                inputMode="decimal"
                value={form.ratePct}
                onChange={(e) => setForm({ ...form, ratePct: e.target.value })}
              />
            </Field>
            <button className="btn">Add rate</button>
          </form>
          <form className="stack" onSubmit={saveWithholding} aria-label="Withholding settings">
            <h3 className="h" style={{ margin: 0 }}>
              Withholding
            </h3>
            <p className="muted" style={{ margin: 0 }}>
              Withholding is recorded as a receipt on a posted sale or purchase, not as a line tax. Add the
              withholding rates above (kind &quot;Withholding&quot;). Check rates and amounts with your
              accountant.
            </p>
            <label className="row" style={{ alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={agent} onChange={(e) => setAgent(e.target.checked)} />
              We withhold tax from vendors (we are a withholding agent)
            </label>
            <div className="row">
              <Field
                label="Suggest a receipt when the amount before VAT is above (ETB)"
                grow={false}
                width={360}
              >
                <input
                  className="in"
                  inputMode="decimal"
                  placeholder="Empty = never suggest"
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                />
              </Field>
              <button className="btn" disabled={act.busy}>
                Save withholding settings
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
