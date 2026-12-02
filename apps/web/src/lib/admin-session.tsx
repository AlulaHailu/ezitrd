'use client';
// Console session context (D-153): who is signed in as staff. English only. Signs out by itself when the server's
// 15-minute idle limit is reached (the server decides; this only leaves in time and sends a heartbeat on real input).
import { useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  adminApi,
  getIdleDeadline,
  onAdminSession,
  refreshAdminSession,
  sendAdminHeartbeat,
  setAdminSession,
  type AdminSession,
} from './admin-api';

interface State {
  session: AdminSession | null;
  loading: boolean;
  /** Step 1: password. Returns the challenge for step 2. */
  start(email: string, password: string): Promise<string>;
  /** Step 2: authenticator code (or a recovery code). Signs in. */
  finish(challenge: string, code: string): Promise<void>;
  signOut(reason?: 'idle'): Promise<void>;
}

const Ctx = createContext<State | null>(null);

export function AdminSessionProvider({ children }: { children: ReactNode }) {
  const [session, setState] = useState<AdminSession | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  useEffect(() => {
    const off = onAdminSession(setState);
    void refreshAdminSession().finally(() => setLoading(false));
    return off;
  }, []);

  // New access token a minute before the old one ends.
  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => void refreshAdminSession(), Math.max(10, session.expiresIn - 60) * 1000);
    return () => clearTimeout(timer);
  }, [session]);

  // Idle: heartbeat after real input (at most once a minute), and leave when the deadline passes.
  useEffect(() => {
    if (!session) return;
    let last = 0;
    const onInput = () => {
      const now = Date.now();
      if (now - last < 60_000) return;
      last = now;
      void sendAdminHeartbeat();
    };
    const events = ['click', 'keydown', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
    const watch = setInterval(() => {
      if (Date.now() >= getIdleDeadline()) {
        setAdminSession(null);
        router.replace('/admin/login?reason=idle');
      }
    }, 5000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, onInput));
      clearInterval(watch);
    };
  }, [session, router]);

  const value: State = {
    session,
    loading,
    async start(email, password) {
      const r = await adminApi<{ step: 'code'; challenge: string }>('/api/admin/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      return r.challenge;
    },
    async finish(challenge, code) {
      const s = await adminApi<AdminSession>('/api/admin/auth/verify', {
        method: 'POST',
        body: { challenge, code },
      });
      setAdminSession(s);
    },
    async signOut() {
      await fetch('/api/admin/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(
        () => undefined,
      );
      setAdminSession(null);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAdminSession(): State {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAdminSession outside AdminSessionProvider');
  return v;
}
