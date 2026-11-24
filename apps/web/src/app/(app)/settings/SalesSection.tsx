'use client';
// Settings -> Sales (settings.manage), D-41 / D-112: what happens when a credit sale takes a customer over the
// credit limit. Warn: the seller confirms and the sale goes ahead. Block: only users allowed to override the
// credit limit (sales.override_credit_limit) can confirm it.
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Alerts, errorText, useAction } from '@/lib/ui';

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
      'Sales settings saved.',
    );
  }

  return (
    <form className="card stack" onSubmit={save}>
      <h2 className="h">Sales</h2>
      <Alerts error={act.error} notice={act.notice} />
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="muted" style={{ marginBottom: 6 }}>
          When a credit sale takes a customer over the credit limit
        </legend>
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="radio" name="credit" checked={block === false} onChange={() => setBlock(false)} />
          Warn: the seller sees a warning and can go ahead
        </label>
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="radio" name="credit" checked={block === true} onChange={() => setBlock(true)} />
          Block: only users allowed to override the credit limit can go ahead
        </label>
      </fieldset>
      <div>
        <button className="btn primary" disabled={act.busy || block === null}>
          Save
        </button>
      </div>
    </form>
  );
}
