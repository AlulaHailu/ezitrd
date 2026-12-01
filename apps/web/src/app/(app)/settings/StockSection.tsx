'use client';
// Settings -> Stock (settings.manage), D-92: how many days back a stock document may be dated, and the date up to
// which the books are closed (nothing may be posted on or before it). Negative stock is always blocked (Q18).
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Alerts, errorText, Field, useAction } from '@/lib/ui';
import { DateInput } from '@/lib/dates';
import { t } from '@/lib/i18n';

interface StockSettings {
  backdateWindowDays: number;
  periodLockedUntil: string | null;
}

export function StockSection() {
  const act = useAction();
  const { setError } = act;
  const [days, setDays] = useState('');
  const [locked, setLocked] = useState('');

  useEffect(() => {
    api<StockSettings>('/api/settings/stock')
      .then((s) => {
        setDays(String(s.backdateWindowDays));
        setLocked(s.periodLockedUntil ?? '');
      })
      .catch((e) => setError(errorText(e)));
  }, [setError]);

  async function save(e: FormEvent) {
    e.preventDefault();
    await act.run(
      () =>
        api('/api/settings/stock', {
          method: 'PATCH',
          body: {
            backdateWindowDays: Number.parseInt(days.trim() || '0', 10),
            periodLockedUntil: locked || null,
          },
        }),
      t('settings.stock.stockSettingsSaved'),
    );
  }

  return (
    <form className="card stack" onSubmit={save}>
      <h2 className="h">{t('common.stock')}</h2>
      <Alerts error={act.error} notice={act.notice} />
      <div className="row">
        <Field label={t('settings.stock.documentsMayBeDatedUp')} grow={false} width={330}>
          <input
            className="in"
            inputMode="numeric"
            required
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </Field>
        <Field label={t('settings.stock.booksClosedUpToAnd')} grow={false} width={300}>
          <DateInput label={t('settings.stock.booksClosedUpToAnd')} value={locked} onChange={setLocked} />
        </Field>
      </div>
      <p className="muted" style={{ margin: 0 }}>
        {t('settings.stock.stockCanNeverGoBelow')}
      </p>
      <div>
        <button className="btn primary" disabled={act.busy}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
