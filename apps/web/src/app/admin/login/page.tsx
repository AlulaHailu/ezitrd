'use client';
// Console sign-in (D-153): password first, then the 6-digit authenticator code (or a recovery code).
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AdminApiError } from '@/lib/admin-api';
import { useAdminSession } from '@/lib/admin-session';

export default function AdminLoginPage() {
  const { start, finish, session, loading } = useAdminSession();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    setIdle(new URLSearchParams(window.location.search).get('reason') === 'idle');
  }, []);
  useEffect(() => {
    if (!loading && session) router.replace('/admin');
  }, [loading, session, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (!challenge) setChallenge(await start(email, password));
      else {
        await finish(challenge, code);
        router.replace('/admin');
      }
    } catch (err) {
      const known = err instanceof AdminApiError ? err : null;
      if (known?.code === 'CHALLENGE_EXPIRED') {
        setChallenge(null);
        setCode('');
      }
      setError(known ? known.message : 'Could not sign in. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="adm-center">
      <form className="adm-card" onSubmit={submit}>
        <span className="adm-badge">EziTrd Admin</span>
        <h1>{challenge ? 'Enter your code' : 'Staff sign-in'}</h1>
        {idle && !error && (
          <div className="notice" role="status">
            You were signed out after 15 minutes of inactivity.
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {!challenge ? (
          <>
            <div>
              <label className="lbl" htmlFor="email">
                Email
              </label>
              <input
                id="email"
                className="in"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="lbl" htmlFor="password">
                Password
              </label>
              <input
                id="password"
                className="in"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </>
        ) : (
          <div>
            <label className="lbl" htmlFor="code">
              6-digit code from your authenticator app (or a recovery code)
            </label>
            <input
              id="code"
              className="in"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
        )}
        <button className="btn primary" style={{ height: 44 }} disabled={busy}>
          {busy ? 'Checking…' : challenge ? 'Sign in' : 'Continue'}
        </button>
      </form>
    </div>
  );
}
