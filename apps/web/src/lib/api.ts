// Browser-side API client. The access token lives only in memory (never localStorage); the refresh token is
// an httpOnly cookie the browser sends to /api/auth/* automatically. On a 401 we refresh once and retry.
import type { Language } from '@ezitrd/shared';

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  role: { id: string; code: string; name: string };
}

export interface SessionPayload {
  accessToken: string;
  expiresIn: number;
  /** Seconds until the server signs this session out for inactivity (D-83). */
  idleRemainingSec: number;
  user: SessionUser;
  permissions: string[];
  /** D-04 / D-110: the calendar every screen uses to show and take dates. Storage is always Gregorian. */
  calendar: 'gregorian' | 'ethiopian';
  /** D-149: the language this user sees the screens in, and the languages offered (Amharic only with AMHARIC_UI). */
  language: Language;
  languages: Language[];
  /** D-152: the business this session belongs to (one address for every business; one session per browser). */
  workspace: { id: string; name: string };
  /** D-153 step 7: set only in a support view (EziTrd staff, read-only, with the business's consent). */
  support?: { staffName: string; until: string };
}

/** Sign-in answer: signed in, or the same email + password opened several businesses and the person chooses. */
export type LoginAnswer = SessionPayload | { chooseWorkspace: { id: string; name: string }[] };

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

let workspaceId: string | null = null;

export function setSession(s: SessionPayload | null): void {
  // D-152: a sign-in to another business in another tab replaced this browser's session. Start this tab afresh
  // in that business, so nothing of the first business stays on screen.
  if (s && workspaceId && s.workspace.id !== workspaceId) {
    accessToken = null;
    window.location.assign('/dashboard');
    return;
  }
  workspaceId = s?.workspace.id ?? null;
  accessToken = s?.accessToken ?? null;
  if (s) noteIdleRemaining(s.idleRemainingSec);
  listeners.forEach((fn) => fn(s));
}

// ---------------------------------------------------------------------------
// D-83 idle timeout, browser side. The SERVER decides (15 min without activity); the browser keeps a copy
// of the deadline only to warn first and to leave cleanly. Every signed-in response says how many seconds
// are left (header x-session-idle-remaining); login and refresh say it in the body.
// ---------------------------------------------------------------------------
const IDLE_MARGIN_MS = 2000; // leave a little before the server would, never after
let idleDeadline = 0; // ms since epoch, this browser's clock
const deadlineListeners = new Set<(at: number) => void>();
let idleHandler: (() => void) | null = null;

export function getIdleDeadline(): number {
  return idleDeadline;
}

/** Deadlines only move later: activity extends the session, nothing shortens it. */
export function extendIdleDeadline(at: number): void {
  if (at <= idleDeadline) return;
  idleDeadline = at;
  deadlineListeners.forEach((fn) => fn(at));
}

export function onIdleDeadline(fn: (at: number) => void): () => void {
  deadlineListeners.add(fn);
  return () => deadlineListeners.delete(fn);
}

function noteIdleRemaining(sec: number | null | undefined): void {
  if (typeof sec === 'number' && Number.isFinite(sec))
    extendIdleDeadline(Date.now() + sec * 1000 - IDLE_MARGIN_MS);
}

/** Signed-in pages register what to do when the server says SESSION_IDLE. Public pages register nothing. */
export function setIdleHandler(fn: () => void): () => void {
  idleHandler = fn;
  return () => {
    if (idleHandler === fn) idleHandler = null;
  };
}

/** Drop the in-memory access token without telling listeners (used just before a full-page redirect). */
export function forgetAccessToken(): void {
  accessToken = null;
}

function sessionIdle(): void {
  accessToken = null;
  if (idleHandler) idleHandler();
  else setSession(null);
}

const errorCode = (body: unknown) => (body as { error?: { code?: string } } | null)?.error?.code;

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function toError(status: number, body: unknown): ApiError {
  const e = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
  return new ApiError(status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${status})`, e?.details);
}

/**
 * POST /api/auth/refresh. A 429 (too many requests from this IP) is not "signed out": the token was not used, so we
 * wait as long as the server asks (at most 10 s) and try once more (D-122).
 */
async function postRefresh(): Promise<Response> {
  const send = () => fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
  const res = await send();
  if (res.status !== 429) return res;
  const wait = Math.min(Math.max(Number.parseInt(res.headers.get('retry-after') ?? '1', 10) || 1, 1), 10);
  await new Promise((r) => setTimeout(r, wait * 1000));
  return send();
}

// ---------------------------------------------------------------------------
// D-153 step 7: support view. The console opens /support-view#<token> in a new tab; the token is kept in this tab's
// sessionStorage only (never a cookie, never sent to another tab) and renewed from the console API while the
// business's grant lasts. The server refuses every write with it, whatever the screen shows.
// ---------------------------------------------------------------------------
export const SUPPORT_VIEW_KEY = 'ezitrd_support_view';
const SUPPORT_ENDED_KEY = 'ezitrd_support_view_ended';

/** This tab was a support view that has ended (shows "the view has ended" instead of the sign-in page). */
export function supportViewEnded(): boolean {
  try {
    return window.sessionStorage.getItem(SUPPORT_ENDED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Called by /support-view with the token from the console: this tab becomes a support view. */
export function beginSupportView(token: string): void {
  window.sessionStorage.removeItem(SUPPORT_ENDED_KEY);
  window.sessionStorage.setItem(SUPPORT_VIEW_KEY, token);
}

export function supportViewToken(): string | null {
  try {
    return window.sessionStorage.getItem(SUPPORT_VIEW_KEY);
  } catch {
    return null;
  }
}

export function endSupportView(): void {
  try {
    if (window.sessionStorage.getItem(SUPPORT_VIEW_KEY))
      window.sessionStorage.setItem(SUPPORT_ENDED_KEY, '1');
    window.sessionStorage.removeItem(SUPPORT_VIEW_KEY);
  } catch {
    // storage blocked: nothing kept
  }
  accessToken = null;
}

interface MeForSupport {
  user: SessionUser;
  permissions: string[];
  calendar: SessionPayload['calendar'];
  workspace: { id: string; name: string };
  support: { staffName: string; until: string } | null;
}

/** Builds the tab's session from the support token: who the business is, what the screens may show. */
async function supportSession(token: string, expiresAt: string | null): Promise<SessionPayload | null> {
  accessToken = token;
  const res = await fetch('/api/me', { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) {
    endSupportView();
    return null;
  }
  const me = (await res.json()) as MeForSupport;
  if (!me.support) {
    endSupportView();
    return null;
  }
  const expiresIn = expiresAt ? Math.max(30, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)) : 300;
  return {
    accessToken: token,
    expiresIn,
    idleRemainingSec: 24 * 3600, // no idle sign-out: the token's own 15 minutes and the grant are the limits
    user: me.user,
    permissions: me.permissions,
    calendar: me.calendar,
    language: 'en',
    languages: ['en'],
    workspace: me.workspace,
    support: me.support,
  };
}

/** The support token of this tab -> session (or null when the view has ended). */
export async function startSupportView(): Promise<SessionPayload | null> {
  const token = supportViewToken();
  const s = token ? await supportSession(token, null) : null;
  setSession(s);
  return s;
}

/** A fresh support token (the console checks the grant and the staff member again). */
async function renewSupportView(token: string): Promise<SessionPayload | null> {
  const res = await fetch('/api/admin/support/renew', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) {
    endSupportView();
    return null;
  }
  const out = (await res.json()) as { token: string; expiresAt: string };
  window.sessionStorage.setItem(SUPPORT_VIEW_KEY, out.token);
  return supportSession(out.token, out.expiresAt);
}

/** One refresh at a time, even if many requests hit 401 together (parallel refreshes would trip reuse detection). */
export function refreshSession(): Promise<SessionPayload | null> {
  const support = supportViewToken();
  if (support) {
    refreshing ??= renewSupportView(support)
      .catch(() => null)
      .then((s) => {
        setSession(s);
        return s;
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  }
  refreshing ??= postRefresh()
    .then(async (res) => {
      const body = await parse(res);
      if (!res.ok && errorCode(body) === 'SESSION_IDLE') {
        sessionIdle();
        return null;
      }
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

type ApiInit = { method?: string; body?: unknown; form?: FormData; keepalive?: boolean };

/** Sends a request with the session's token; refreshes an expired token once and resends. */
async function send(path: string, init: ApiInit): Promise<Response> {
  // D-95: every signed-in POST carries a fresh Idempotency-Key. One key per call, so the retry after a token
  // refresh below reuses it and the server replays instead of posting the same document twice.
  const method = init.method ?? 'GET';
  const idemKey = method === 'POST' && !path.startsWith('/api/auth/') ? randomKey() : null;
  const sendOnce = () =>
    fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(idemKey ? { 'idempotency-key': idemKey } : {}),
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
      keepalive: init.keepalive ?? false,
    });
  let res = await sendOnce();
  const retryable = !path.startsWith('/api/auth/') || path === HEARTBEAT;
  if (res.status === 401 && accessToken && retryable) {
    // An expired access token is refreshed once; an idle session is not (refreshing would be refused anyway).
    if (errorCode(await parse(res.clone())) !== 'SESSION_IDLE' && (await refreshSession()))
      res = await sendOnce();
  }
  const remaining = res.headers.get('x-session-idle-remaining');
  if (remaining !== null) noteIdleRemaining(Number(remaining));
  return res;
}

export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const res = await send(path, init);
  const body = await parse(res);
  if (!res.ok) {
    const err = toError(res.status, body);
    if (err.code === 'SESSION_IDLE') sessionIdle();
    throw err;
  }
  return body as T;
}

/** A file answer the browser cannot fetch by itself because it needs the access token (the logo, D-152), as an
 *  object URL for <img src>. The caller revokes it when done. */
export async function blobUrl(path: string): Promise<string> {
  const res = await send(path, {});
  if (!res.ok) throw toError(res.status, await parse(res));
  return URL.createObjectURL(await res.blob());
}

/** Downloads a file answer (e.g. the data export) and hands it to the browser as a saved file. */
export async function download(path: string, fallbackName: string): Promise<void> {
  const res = await send(path, {});
  if (!res.ok) {
    const err = toError(res.status, await parse(res));
    if (err.code === 'SESSION_IDLE') sessionIdle();
    throw err;
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const HEARTBEAT = '/api/auth/activity';

/** 32 random hex characters (crypto.getRandomValues works on plain http too, randomUUID does not everywhere). */
function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Tell the server the user is here. Call ONLY after real input (click, key, scroll, touch), at most once a minute. */
export async function sendHeartbeat(): Promise<void> {
  if (!accessToken || supportViewToken()) return; // a support view writes nothing, not even activity
  // keepalive: a click on a link still records the activity while the page unloads.
  await api(HEARTBEAT, { method: 'POST', keepalive: true }).catch(() => undefined);
}

/** The signed-in business's name, colour, logo and status (from /api/me). */
export interface Branding {
  companyName: string;
  brandColor: string;
  /** Needs the access token: show it with useLogo() / blobUrl(), not as a plain <img src>. */
  logoUrl: string | null;
  status: string;
}

/** What the sign-in pages need before any business is known (D-152): only the languages offered (D-149). */
export interface PublicInfo {
  languages: Language[];
}
