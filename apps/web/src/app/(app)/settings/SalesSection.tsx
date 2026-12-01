'use client';
// Settings -> Sales (settings.manage), D-41 / D-112: what happens when a credit sale takes a customer over the
// credit limit. Warn: the seller confirms and the sale goes ahead. Block: only users allowed to override the
// credit limit (sales.override_credit_limit) can confirm it.
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Alerts, errorText, useAction } from '@/lib/ui';
import { t } from '@/lib/i18n';

export function SalesSection() {
  const act = useAction();
  const { setError } = act;
  const [block, setBlock] = useState<boolean | null>(null);

  useEffect(() => {
    api<{ blockOverCreditLimit: boolean }>('/api/settings/sales')
      .then((s) => setBlock(s.blockOverCreditLimit))
      .catch((e) => setError(errorText(e)));
  }, [setError]);

  async function save(e: FormEvent) {
    e.preventDefault();
    await act.run(
      () => api('/api/settings/sales', { method: 'PATCH', body: { blockOverCreditLimit: !!block } }),
      t('settings.sales.salesSettingsSaved'),
    );
  }

  return (
    <form className="card stack" onSubmit={save}>
      <h2 className="h">{t('common.sales')}</h2>
      <Alerts error={act.error} notice={act.notice} />
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="muted" style={{ marginBottom: 6 }}>
          {t('settings.sales.whenACreditSaleTakes')}
        </legend>
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="radio" name="credit" checked={block === false} onChange={() => setBlock(false)} />
          {t('settings.sales.warnTheSellerSeesA')}
        </label>
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="radio" name="credit" checked={block === true} onChange={() => setBlock(true)} />
          {t('settings.sales.blockOnlyUsersAllowedTo')}
        </label>
      </fieldset>
      <div>
        <button className="btn primary" disabled={act.busy || block === null}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
