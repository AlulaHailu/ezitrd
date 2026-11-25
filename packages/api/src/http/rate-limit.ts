// Fixed-window rate limiter kept in memory (replaces @fastify/rate-limit, D-127). Like before, the counts live
// in one process: fine for one app instance (docs/05 §3); several instances would need a shared store.

/** '1 minute', '15 minutes', '30 seconds', '1 hour' -> milliseconds. Anything else throws at startup. */
export function parseWindow(s: string): number {
  const m = /^(\d+)\s+(second|minute|hour)s?$/.exec(s.trim());
  if (!m) throw new Error(`Unknown rate-limit window: "${s}"`);
  const unit = { second: 1000, minute: 60_000, hour: 3_600_000 }[m[2] as 'second' | 'minute' | 'hour'];
  return Number(m[1]) * unit;
}

export type Hit = { ok: true } | { ok: false; retryAfterSec: number };

export class RateLimiter {
  private windows = new Map<string, { count: number; resetAt: number }>();
  private nextSweep = 0;

  get size(): number {
    return this.windows.size;
  }

  /** Counts one request for `key`. The window starts at the first request and lasts windowMs. */
  hit(key: string, max: number, windowMs: number, now = Date.now()): Hit {
    this.sweep(now);
    let w = this.windows.get(key);
    if (!w || now >= w.resetAt) {
      w = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, w);
    }
    w.count++;
    if (w.count <= max) return { ok: true };
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((w.resetAt - now) / 1000)) };
  }

  /** Drops windows that have ended, at most once a second. */
  private sweep(now: number): void {
    if (now < this.nextSweep) return;
    this.nextSweep = now + 1000;
    for (const [k, w] of this.windows) if (now >= w.resetAt) this.windows.delete(k);
  }
}
