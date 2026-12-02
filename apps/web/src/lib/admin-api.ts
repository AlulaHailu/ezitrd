// Browser-side client of the platform admin console (D-153). Same idea as lib/api.ts for businesses, but a separate
// session: its own in-memory access token, its own refresh cookie (path /api/admin/auth), its own routes. The console
// is English only (plan §2), so no t() here.

export interface AdminInfo {
  id: string;
  email: string;
  fullName: string;
  role: 'owner' | 'support';
}

export interface AdminSession {
  accessToken: string;
  expiresIn: number;
  /** Seconds until the server signs this session out for inactivity (15 min). */
  idleRemainingSec: number;
  admin: AdminInfo;
}

export class AdminApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<AdminSession | null> | null = null;
const listeners = new Set<(s: AdminSession | null) => void>();
const IDLE_MARGIN_MS = 2000; // leave a little before the server would, never after
let idleDeadline = 0;

export function onAdminSession(fn: (s: AdminSession | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setAdminSession(s: AdminSession | null): void {
  accessToken = s?.accessToken ?? null;
  if (s) idleDeadline = Date.now() + s.idleRemainingSec * 1000 - IDLE_MARGIN_MS;
  listeners.forEach((fn) => fn(s));
}

export const getIdleDeadline = (): number => idleDeadline;
/** Deadlines only move later: activity extends the session, nothing shortens it. */
function noteIdleRemaining(sec: number | null | undefined): void {
  if (typeof sec === 'number' && Number.isFinite(sec))
    idleDeadline = Math.max(idleDeadline, Date.now() + sec * 1000 - IDLE_MARGIN_MS);
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function toError(status: number, body: unknown): AdminApiError {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  return new AdminApiError(status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${status})`);
}

/** One refresh at a time, even if several requests hit 401 together (parallel refreshes would trip reuse detection). */
export function refreshAdminSession(): Promise<AdminSession | null> {
  refreshing ??= fetch('/api/admin/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    .then(async (res) => {
      const body = await parse(res);
      const s = res.ok ? (body as AdminSession) : null;
      setAdminSession(s);
      return s;
    })
    .catch(() => {
      setAdminSession(null);
      return null;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

type Init = { method?: string; body?: unknown; keepalive?: boolean };

async function send(path: string, init: Init): Promise<Response> {
  const once = () =>
    fetch(path, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      keepalive: init.keepalive ?? false,
    });
  let res = await once();
  const code =
    res.status === 401
      ? ((await parse(res.clone())) as { error?: { code?: string } } | null)?.error?.code
      : null;
  if (res.status === 401 && accessToken && code !== 'SESSION_IDLE' && !path.startsWith('/api/admin/auth/')) {
    if (await refreshAdminSession()) res = await once();
  }
  const remaining = res.headers.get('x-session-idle-remaining');
  if (remaining !== null) noteIdleRemaining(Number(remaining));
  return res;
}

export async function adminApi<T>(path: string, init: Init = {}): Promise<T> {
  const res = await send(path, init);
  const body = await parse(res);
  if (!res.ok) {
    const err = toError(res.status, body);
    if (err.code === 'SESSION_IDLE') setAdminSession(null);
    throw err;
  }
  return body as T;
}

/** Tell the server the person is here. Call ONLY after real input (click, key), at most once a minute. */
export async function sendAdminHeartbeat(): Promise<void> {
  if (!accessToken) return;
  await adminApi('/api/admin/auth/activity', { method: 'POST', keepalive: true }).catch(() => undefined);
}
