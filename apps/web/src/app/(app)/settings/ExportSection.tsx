'use client';
// Settings -> Your data (settings.manage), D-142: download everything the business has in EziTrd as one ZIP of
// CSV files (opens in Excel). Works while the account is read-only too.
import { useState } from 'react';
import { download } from '@/lib/api';
import { Alerts, errorText } from '@/lib/ui';
import { t } from '@/lib/i18n';

export function ExportSection() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function run() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await download('/api/export', 'ezitrd-export.zip');
      setNotice(t('settings.export.downloadStartedKeepTheFile'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack">
      <h2 className="h">{t('settings.export.yourData')}</h2>
      <p className="muted">{t('settings.export.downloadAllYourDataItems')}</p>
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => void run()}>
          {busy ? t('settings.export.preparing') : t('settings.export.downloadAllDataZip')}
        </button>
      </div>
      <Alerts error={error} notice={notice} />
    </div>
  );
}
