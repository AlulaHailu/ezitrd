'use client';
// System (D-153 step 3): the ops:check results, live.
import { ErrorNote, fmtWhen, useAdminData } from '@/lib/admin-ui';

interface Sys {
  findings: { level: 'ok' | 'warn'; text: string }[];
  uptimeSec: number;
  node: string;
  checkedAt: string;
}

export default function SystemPage() {
  const { data, error, reload } = useAdminData<Sys>('/api/admin/system');
  return (
    <>
      <h1>System</h1>
      <ErrorNote error={error} />
      {data && (
        <div className="adm-section">
          <h2>
            Checks{' '}
            <button className="btn small" style={{ marginLeft: 8 }} onClick={reload}>
              Check again
            </button>
          </h2>
          <ul className="adm-attn">
            {data.findings.map((f, i) => (
              <li key={i}>
                <span>{f.text}</span>
                <span className={`adm-chip ${f.level === 'warn' ? 'grace' : 'active'}`}>
                  {f.level === 'warn' ? 'Warning' : 'OK'}
                </span>
              </li>
            ))}
          </ul>
          <p className="muted" style={{ fontSize: 12 }}>
            Checked {fmtWhen(data.checkedAt)}. The app has been running {Math.round(data.uptimeSec / 60)}{' '}
            minutes (Node {data.node}). Scheduled-job runs and mail results are not recorded yet.
          </p>
        </div>
      )}
    </>
  );
}
