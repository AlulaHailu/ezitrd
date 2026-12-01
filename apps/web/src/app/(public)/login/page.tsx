'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { safeNext } from '@/lib/idle';
import { useSession } from '@/lib/session';
import { AuthFrame, TenantNote } from '../AuthFrame';
import { t } from '@/lib/i18n';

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
      setError(err instanceof ApiError ? err.message : t('login.list.couldNotSignInTry'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <form onSubmit={submit}>
        <h1 style={{ fontSize: 28 }}>{t('login.list.signInToYourWorkspace')}</h1>
        {idle && !error && (
          <div className="notice" role="status">
            {t('login.list.youWereSignedOutAfter')}
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div>
          <label className="lbl" htmlFor="email">
            {t('common.email')}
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
            {t('login.list.password')}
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
          {busy ? t('login.list.signingIn') : t('login.list.signIn')}
        </button>
        <a href="/forgot-password" style={{ fontSize: 13 }}>
          {t('login.list.forgotPassword')}
        </a>
        <TenantNote />
      </form>
    </AuthFrame>
  );
}
