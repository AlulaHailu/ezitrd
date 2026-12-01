'use client';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { AuthFrame } from '../AuthFrame';
import { t } from '@/lib/i18n';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: { email },
      });
      setMessage(r.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('common.somethingWentWrong'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <form onSubmit={submit}>
        <h1 style={{ fontSize: 28 }}>{t('forgotPassword.list.resetYourPassword')}</h1>
        {message ? (
          <div className="notice" role="status">
            {message}
          </div>
        ) : (
          <>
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
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <button className="btn primary" disabled={busy}>
              {t('forgotPassword.list.sendResetLink')}
            </button>
          </>
        )}
        <a href="/login" style={{ fontSize: 13 }}>
          {t('forgotPassword.list.backToSignIn')}
        </a>
      </form>
    </AuthFrame>
  );
}
