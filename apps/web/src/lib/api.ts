// Browser-side API client. The access token lives only in memory (never localStorage); the refresh token is
// an httpOnly cookie the browser sends to /api/auth/* automatically. On a 401 we refresh once and retry.
export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  role: { id: string; code: string; name: string };
}

export interface SessionPayload {
  accessToken: string;
  expiresIn: number;
  user: SessionUser;
  permissions: string[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<SessionPayload | null> | null = null;
const listeners = new Set<(s: SessionPayload | null) => void>();

export function onSession(fn: (s: SessionPayload | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setSession(s: SessionPayload | null): void {
  accessToken = s?.accessToken ?? null;
  listeners.forEach((fn) => fn(s));
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function toError(status: number, body: unknown): ApiError {
  const e = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
  return new ApiError(status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${status})`, e?.details);
}

/** One refresh at a time, even if many requests hit 401 together (parallel refreshes would trip reuse detection). */
export function refreshSession(): Promise<SessionPayload | null> {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    .then(async (res) => {
      const body = await parse(res);
      const s = res.ok ? (body as SessionPayload) : null;
      setSession(s);
      return s;
    })
    .catch(() => {
      setSession(null);
      return null;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; form?: FormData } = {},
): Promise<T> {
  const send = () =>
    fetch(path, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    });
  let res = await send();
  if (res.status === 401 && accessToken && !path.startsWith('/api/auth/')) {
    if (await refreshSession()) res = await send();
  }
  const body = await parse(res);
  if (!res.ok) throw toError(res.status, body);
  return body as T;
}

export interface Branding {
  companyName: string;
  brandColor: string;
  logoUrl: string | null;
  status: string;
}
