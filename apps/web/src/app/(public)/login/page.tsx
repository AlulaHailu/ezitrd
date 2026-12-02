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
  // D-152: this email + password open several businesses; the person picks one (the password is checked again).
  const [choices, setChoices] = useState<{ id: string; name: string }[] | null>(null);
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

  async function attempt(workspaceId?: string) {
    setError('');
    setBusy(true);
    try {
      const choose = await signIn(email, password, workspaceId);
      if (choose) setChoices(choose);
      else router.replace(after);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('login.list.couldNotSignInTry'));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void attempt();
  }

  function startOver() {
    setChoices(null);
    setPassword('');
    setError('');
  }

  if (choices) {
    return (
      <AuthFrame>
        <div className="stack">
          <h1 style={{ fontSize: 28 }}>{t('login.list.chooseWorkspace')}</h1>
          <p className="muted">{t('login.list.chooseWorkspaceHint')}</p>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {choices.map((c) => (
            <button
              key={c.id}
              type="button"
              className="btn"
              style={{ height: 48, justifyContent: 'flex-start' }}
              disabled={busy}
              onClick={() => void attempt(c.id)}
            >
              {c.name}
            </button>
          ))}
          <button type="button" className="btn small" onClick={startOver}>
            {t('login.list.useAnotherEmail')}
          </button>
        </div>
      </AuthFrame>
    );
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
