'use client';
// Settings -> Your data (settings.manage), D-142: download everything the business has in EziTrd as one ZIP of
// CSV files (opens in Excel). Works while the account is read-only too.
import { useState } from 'react';
import { download } from '@/lib/api';
import { Alerts, errorText } from '@/lib/ui';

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
      setNotice('Download started. Keep the file safe: it contains your customers and costs.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack">
      <h2 className="h">Your data</h2>
      <p className="muted">
        Download all your data: items, stock and batches, purchases, sales, payments, customers, vendors,
        users (without passwords) and the history of changes. One ZIP file with a spreadsheet (CSV) per list;
        it opens in Excel. Amounts are exactly as stored.
      </p>
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => void run()}>
          {busy ? 'Preparing…' : 'Download all data (ZIP)'}
        </button>
      </div>
      <Alerts error={error} notice={notice} />
    </div>
  );
}
