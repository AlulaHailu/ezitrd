'use client';
// First visit of a new staff member (D-153): the one-time link from `pnpm admin:create`. Choose a password, add the
// account to an authenticator app, prove it with a code, then save the 10 recovery codes (shown once).
import { useEffect, useState, type FormEvent } from 'react';
import { adminApi, AdminApiError } from '@/lib/admin-api';

interface Start {
  email: string;
  fullName: string;
  secret: string;
  otpauthUri: string;
}

export default function AdminSetupPage() {
  const [token, setToken] = useState('');
  const [info, setInfo] = useState<Start | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const tk = new URLSearchParams(window.location.search).get('token') ?? '';
    setToken(tk);
    adminApi<Start>('/api/admin/auth/setup/start', { method: 'POST', body: { token: tk } })
      .then(setInfo)
      .catch((e) => setError(e instanceof AdminApiError ? e.message : 'This link is not valid.'));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const r = await adminApi<{ recoveryCodes: string[] }>('/api/admin/auth/setup/finish', {
        method: 'POST',
        body: { token, password, code },
      });
      setCodes(r.recoveryCodes);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Could not finish. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <div className="adm-center">
        <div className="adm-card">
          <span className="adm-badge">EziTrd Admin</span>
          <h1>Save your recovery codes</h1>
          <p className="muted">
            Each code works once if you lose your phone. They are shown only now. Write them down or put them
            in a password manager.
          </p>
          <div className="adm-codes" data-testid="recovery-codes">
            {codes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <a className="btn primary" style={{ height: 44 }} href="/admin/login">
            I saved them: go to sign-in
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="adm-center">
      <form className="adm-card" onSubmit={submit}>
        <span className="adm-badge">EziTrd Admin</span>
        <h1>Set up your account</h1>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {info && (
          <>
            <p className="muted">
              {info.fullName} · {info.email}
            </p>
            <div>
              <div className="lbl">1. Add EziTrd Admin to your authenticator app</div>
              <p className="muted" style={{ fontSize: 13 }}>
                In the app choose “enter a setup key” and type this key (or open the link on the phone that
                has the app).
              </p>
              <div className="adm-secret" data-testid="setup-secret">
                {info.secret.replace(/(.{4})/g, '$1 ').trim()}
              </div>
              <a href={info.otpauthUri} style={{ fontSize: 13 }}>
                Open in authenticator app
              </a>
            </div>
            <div>
              <label className="lbl" htmlFor="password">
                2. Choose a password (at least 12 characters)
              </label>
              <input
                id="password"
                className="in"
                type="password"
                autoComplete="new-password"
                minLength={12}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div>
              <label className="lbl" htmlFor="code">
                3. The 6-digit code the app shows now
              </label>
              <input
                id="code"
                className="in"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <button className="btn primary" style={{ height: 44 }} disabled={busy}>
              {busy ? 'Saving…' : 'Finish setup'}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
