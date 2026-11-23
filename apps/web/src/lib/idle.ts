// D-83 idle sign-out, browser side: the cross-tab channel and the one way out.
// Tabs of the same browser share one session (one refresh cookie), so they share one deadline:
// activity in any tab keeps all of them signed in, and when one tab signs out for inactivity, all do.
import { extendIdleDeadline, forgetAccessToken } from './api';

export const HEARTBEAT_EVERY_MS = 60_000; // at most one heartbeat a minute (across all tabs)

type Msg = { type: 'deadline'; at: number } | { type: 'beat'; at: number } | { type: 'idle' };

let channel: BroadcastChannel | null = null;
let lastBeatAt = 0;
let ending = false;

export function idleChannel(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel('ezitrd-session');
  channel.onmessage = (e: MessageEvent<Msg>) => {
    const m = e.data;
    if (m.type === 'deadline') extendIdleDeadline(m.at);
    else if (m.type === 'beat') lastBeatAt = Math.max(lastBeatAt, m.at);
    else if (m.type === 'idle') signOutIdle(false);
  };
  return channel;
}

export function shareDeadline(at: number): void {
  idleChannel()?.postMessage({ type: 'deadline', at } satisfies Msg);
}

export function lastHeartbeatAt(): number {
  return lastBeatAt;
}

export function markHeartbeat(at: number): void {
  lastBeatAt = at;
  idleChannel()?.postMessage({ type: 'beat', at } satisfies Msg);
}

/** Only same-origin paths, so ?next= cannot send the user to another site after sign-in. */
export function safeNext(next: string | null | undefined): string | null {
  if (!next || !/^\/(?![/\\])[^\s\\]*$/.test(next)) return null;
  if (next === '/login' || next.startsWith('/login?')) return null;
  return next;
}

/** Sign out for inactivity: end the server session, then go to the sign-in page and come back here after. */
export function signOutIdle(broadcast = true): void {
  if (ending) return;
  ending = true;
  forgetAccessToken();
  if (broadcast) idleChannel()?.postMessage({ type: 'idle' } satisfies Msg);
  const here = window.location.pathname + window.location.search;
  const next = safeNext(here);
  const target = `/login?reason=idle${next ? `&next=${encodeURIComponent(next)}` : ''}`;
  // Logout clears the refresh cookie, so the sign-in page does not try to resume the dead session.
  void fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
    .catch(() => undefined)
    .finally(() => window.location.assign(target));
}
