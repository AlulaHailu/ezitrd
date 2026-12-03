'use client';
// Session context: who is signed in and what they may do. Permissions here only decide what the UI shows;
// the API checks every request itself.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  api,
  endSupportView,
  onSession,
  refreshSession,
  setSession,
  startSupportView,
  supportViewToken,
  type LoginAnswer,
  type SessionPayload,
} from './api';

interface SessionState {
  session: SessionPayload | null;
  loading: boolean;
  can(permission: string): boolean;
  /** Signed in -> null. The same email + password open several businesses (D-152) -> the ones to choose from;
   *  call again with the chosen workspaceId. */
  signIn(
    email: string,
    password: string,
    workspaceId?: string,
  ): Promise<{ id: string; name: string }[] | null>;
  signOut(): Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setState] = useState<SessionPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const off = onSession(setState);
    // The platform admin console (/admin, D-153) has its own session; a business refresh there is wasted.
    if (window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin/')) setLoading(false);
    // D-153 step 7: this tab is a support view (token in this tab's storage), not a business sign-in.
    else if (supportViewToken()) void startSupportView().finally(() => setLoading(false));
    else void refreshSession().finally(() => setLoading(false));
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
    async signIn(email, password, workspaceId) {
      const answer = await api<LoginAnswer>('/api/auth/login', {
        method: 'POST',
        body: { email, password, ...(workspaceId ? { workspaceId } : {}) },
      });
      if ('chooseWorkspace' in answer) return answer.chooseWorkspace;
      setSession(answer);
      return null;
    },
    async signOut() {
      if (session?.support) {
        endSupportView(); // leaving a support view touches nothing on the server
        setSession(null);
        return;
      }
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
