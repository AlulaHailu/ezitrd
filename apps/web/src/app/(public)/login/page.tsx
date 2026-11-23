'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { safeNext } from '@/lib/idle';
import { useSession } from '@/lib/session';
import { AuthFrame, TenantNote } from '../AuthFrame';

export default function LoginPage() {
  const { signIn, session, loading } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Read from the URL after mount (window is not available during the server render).
  const [after, setAfter] = useState('/dashboard');
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setAfter(safeNext(q.get('next')) ?? '/dashboard');
    setIdle(q.get('reason') === 'idle');
  }, []);

  useEffect(() => {
    if (!loading && session) router.replace(after);
  }, [loading, session, router, after]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await signIn(email, password);
      router.replace(after);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <form onSubmit={submit}>
        <h1 style={{ fontSize: 28 }}>Sign in to your workspace</h1>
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
        <button className="btn primary" style={{ height: 44 }} disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <a href="/forgot-password" style={{ fontSize: 13 }}>
          Forgot password?
        </a>
        <TenantNote />
      </form>
    </AuthFrame>
  );
}
