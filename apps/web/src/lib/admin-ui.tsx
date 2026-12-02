'use client';
// Small helpers shared by the console's read screens (D-153). English only; no business data is ever shown here.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { adminApi, AdminApiError } from '@/lib/admin-api';

/** Load a console API path; re-load when the path changes. */
export function useAdminData<T>(path: string | null): {
  data: T | null;
  error: string;
  loading: boolean;
  reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true; // a slow answer for an old filter must not replace the newer one
    setLoading(true);
    adminApi<T>(path)
      .then((r) => {
        if (!alive) return;
        setData(r);
        setError('');
      })
      .catch((e) => alive && setError(e instanceof AdminApiError ? e.message : 'Could not load.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, loading, reload };
}

export function ErrorNote({ error }: { error: string }): ReactNode {
  return error ? (
    <div className="error" role="alert">
      {error}
    </div>
  ) : null;
}

/** "1234567.5" -> "1,234,567.50" by text, never through a float. */
export function fmtEtb(v: string | null | undefined): string {
  if (v === null || v === undefined) return '—';
  const [i = '0', f = ''] = v.split('.');
  const neg = i.startsWith('-');
  const digits = (neg ? i.slice(1) : i).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${digits}.${(f + '00').slice(0, 2)}`;
}

const TZ = 'Africa/Addis_Ababa';
const DATE = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: TZ });
const DATETIME = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: TZ,
});
/** A date (YYYY-MM-DD) or a timestamp, as "15 Jun 2036" in Addis Ababa time. */
export const fmtDay = (v: string | null | undefined): string => {
  if (!v) return '—';
  return DATE.format(new Date(v.length === 10 ? `${v}T12:00:00+03:00` : v));
};
export const fmtWhen = (v: string | null | undefined): string => (v ? DATETIME.format(new Date(v)) : '—');

export const STATUS_LABEL: Record<string, string> = {
  trial: 'Trial',
  active: 'Active',
  grace: 'Grace',
  read_only: 'Read-only',
  closed: 'Closed',
};

export function StatusChip({ status }: { status: string }): ReactNode {
  return <span className={`adm-chip ${status}`}>{STATUS_LABEL[status] ?? status}</span>;
}
