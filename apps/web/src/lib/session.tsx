'use client';
// Session context: who is signed in and what they may do. Permissions here only decide what the UI shows;
// the API checks every request itself.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, onSession, refreshSession, setSession, type SessionPayload } from './api';

interface SessionState {
  session: SessionPayload | null;
  loading: boolean;
  can(permission: string): boolean;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setState] = useState<SessionPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const off = onSession(setState);
    void refreshSession().finally(() => setLoading(false));
    return off;
  }, []);

  // Refresh the access token a minute before it expires.
  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => void refreshSession(), Math.max(10, session.expiresIn - 60) * 1000);
    return () => clearTimeout(timer);
  }, [session]);

  const value: SessionState = {
    session,
    loading,
    can: (p) => !!session?.permissions.includes(p),
    async signIn(email, password) {
      setSession(await api<SessionPayload>('/api/auth/login', { method: 'POST', body: { email, password } }));
    },
    async signOut() {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
      setSession(null);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
