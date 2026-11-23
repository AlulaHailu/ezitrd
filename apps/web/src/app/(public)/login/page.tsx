'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { AuthFrame, TenantNote } from '../AuthFrame';

export default function LoginPage() {
  const { signIn, session, loading } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loading && session) router.replace('/dashboard');
  }, [loading, session, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await signIn(email, password);
      router.replace('/dashboard');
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
