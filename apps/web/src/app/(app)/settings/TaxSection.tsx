'use client';
// Settings → Tax (settings.manage). Tax is OFF by default (D-42). Turning it on adds the default rates
// VAT 15% and Withholding 3% for each kind the business has no rate of yet (D-126); the business may change,
// deactivate or add rates. Turning tax off keeps the rates and the items' tax choices; they are ignored.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Alerts, errorText, Field, fmtDec, trimDec, useAction } from '@/lib/ui';
import { useConfirm } from '@/lib/confirm';
import { t } from '@/lib/i18n';

interface Rate {
  id: string;
  kind: 'vat' | 'withholding' | 'other';
  name: string;
  ratePct: string;
  isActive: boolean;
}
const KIND_LABEL = () =>
  ({ vat: 'VAT', withholding: t('common.withholding'), other: t('common.other') }) as const;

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
      await act.run(
        () => api('/api/settings/tax', { method: 'PATCH', body }),
        t('settings.tax.withholdingSettingsSaved'),
      )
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
            title: t('settings.tax.turnTaxOn'),
            message: t('settings.tax.taxFieldsWillAppearOn'),
            confirmLabel: t('settings.tax.yesTurnTaxOn'),
          }
        : {
            title: t('settings.tax.turnTaxOff'),
            message: t('settings.tax.taxFieldsDisappearEverywhereRates'),
            confirmLabel: t('settings.tax.yesTurnTaxOff'),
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
        ? t('settings.tax.taxTurnedOff')
        : added.length > 0
          ? t('settings.tax.taxTurnedOnDefaultRates', { v: added.map((r) => r.name).join(', ') })
          : t('settings.tax.taxTurnedOn'),
    );
    await load();
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (
      await act.run(
        () => api('/api/tax-rates', { method: 'POST', body: form }),
        t('settings.tax.rateAdded', { name: form.name.trim() }),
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
      <h2 className="h">{t('common.tax')}</h2>
      <Alerts error={act.error} notice={act.notice} />
      <div className="row" style={{ alignItems: 'center' }}>
        <span>
          {t('settings.tax.taxIs')} <strong>{enabled ? t('settings.tax.on') : t('settings.tax.off')}</strong>.
        </span>
        <button className="btn small" disabled={act.busy} onClick={() => void toggle()}>
          {enabled ? t('settings.tax.turnTaxOff2') : t('settings.tax.turnTaxOn2')}
        </button>
      </div>
      {!enabled ? (
        <p className="muted" style={{ margin: 0 }}>
          {t('settings.tax.whileTaxIsOffNo')}
        </p>
      ) : (
        <>
          <p className="muted" style={{ margin: 0 }}>
            {t('settings.tax.whenTaxIsTurnedOn')}
          </p>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t('settings.tax.kind')}</th>
                  <th>{t('common.name')}</th>
                  <th className="num">{t('settings.tax.rate')}</th>
                  <th>{t('common.status')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rates.map((r) =>
                  editId === r.id ? (
                    <tr key={r.id}>
                      <td>{KIND_LABEL()[r.kind]}</td>
                      <td>
                        <input
                          className="in sm"
                          aria-label={t('common.name')}
                          value={edit.name}
                          onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                        />
                      </td>
                      <td className="num">
                        <input
                          className="in sm"
                          aria-label={t('settings.tax.rate')}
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
                          onClick={() => void patch(r.id, edit, t('settings.tax.rateSaved'))}
                        >
                          {t('common.save')}
                        </button>{' '}
                        <button className="btn small" onClick={() => setEditId(null)}>
                          {t('common.cancel')}
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={r.id} className={r.isActive ? '' : 'dim'}>
                      <td>{KIND_LABEL()[r.kind]}</td>
                      <td>{r.name}</td>
                      <td className="num">{fmtDec(r.ratePct)}</td>
                      <td>
                        <span className={`pill ${r.isActive ? 'ok' : 'mute'}`}>
                          {r.isActive ? t('settings.tax.active') : t('common.inactive')}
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
                          {t('common.edit')}
                        </button>{' '}
                        <button
                          className="btn small"
                          onClick={() =>
                            void patch(
                              r.id,
                              { isActive: !r.isActive },
                              r.isActive
                                ? t('settings.tax.rateDeactivated')
                                : t('settings.tax.rateReactivated'),
                            )
                          }
                        >
                          {r.isActive ? t('common.deactivate') : t('common.reactivate')}
                        </button>
                      </td>
                    </tr>
                  ),
                )}
                {rates.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      {t('settings.tax.noRatesYet')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <form className="row" onSubmit={add}>
            <Field label={t('settings.tax.kind')} grow={false} width={150}>
              <select
                className="in"
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as Rate['kind'] })}
              >
                <option value="vat">{t('settings.tax.vat')}</option>
                <option value="withholding">{t('common.withholding')}</option>
                <option value="other">{t('common.other')}</option>
              </select>
            </Field>
            <Field label={t('common.name')}>
              <input
                className="in"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label={t('settings.tax.rate')} grow={false} width={110}>
              <input
                className="in"
                required
                inputMode="decimal"
                value={form.ratePct}
                onChange={(e) => setForm({ ...form, ratePct: e.target.value })}
              />
            </Field>
            <button className="btn">{t('settings.tax.addRate')}</button>
          </form>
          <form
            className="stack"
            onSubmit={saveWithholding}
            aria-label={t('settings.tax.withholdingSettings')}
          >
            <h3 className="h" style={{ margin: 0 }}>
              {t('common.withholding')}
            </h3>
            <p className="muted" style={{ margin: 0 }}>
              {t('settings.tax.withholdingIsRecordedAsA')}
            </p>
            <label className="row" style={{ alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={agent} onChange={(e) => setAgent(e.target.checked)} />
              {t('settings.tax.weWithholdTaxFromVendors')}
            </label>
            <div className="row">
              <Field label={t('settings.tax.suggestAReceiptWhenThe')} grow={false} width={360}>
                <input
                  className="in"
                  inputMode="decimal"
                  placeholder={t('settings.tax.emptyNeverSuggest')}
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                />
              </Field>
              <button className="btn" disabled={act.busy}>
                {t('settings.tax.saveWithholdingSettings')}
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
