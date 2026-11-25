// In-memory fixed-window rate limiter that replaces @fastify/rate-limit (D-127). One process, as today (docs/05 §3).
import { describe, expect, it } from 'vitest';
import { parseWindow, RateLimiter } from './rate-limit';

describe('parseWindow', () => {
  it('reads the strings used in the route table', () => {
    expect(parseWindow('1 minute')).toBe(60_000);
    expect(parseWindow('15 minutes')).toBe(15 * 60_000);
    expect(parseWindow('30 seconds')).toBe(30_000);
    expect(parseWindow('1 hour')).toBe(3_600_000);
  });

  it('refuses anything else (a typo must not silently mean "no limit")', () => {
    expect(() => parseWindow('1 fortnight')).toThrow();
    expect(() => parseWindow('minute')).toThrow();
  });
});

describe('RateLimiter', () => {
  it('allows max hits per window, then refuses with Retry-After until the window ends', () => {
    const rl = new RateLimiter();
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) expect(rl.hit('login|1.2.3.4', 3, 60_000, t0 + i).ok).toBe(true);
    const refused = rl.hit('login|1.2.3.4', 3, 60_000, t0 + 10_000);
    expect(refused).toEqual({ ok: false, retryAfterSec: 50 });
  });

  it('Retry-After is rounded up and at least 1 second', () => {
    const rl = new RateLimiter();
    rl.hit('k', 1, 60_000, 0);
    expect(rl.hit('k', 1, 60_000, 59_999)).toEqual({ ok: false, retryAfterSec: 1 });
    expect(rl.hit('k', 1, 60_000, 500)).toEqual({ ok: false, retryAfterSec: 60 });
  });

  it('a new window starts after the old one ends', () => {
    const rl = new RateLimiter();
    rl.hit('k', 1, 60_000, 0);
    expect(rl.hit('k', 1, 60_000, 60_000).ok).toBe(true);
  });

  it('keys are independent (other IP, other route)', () => {
    const rl = new RateLimiter();
    rl.hit('login|1.1.1.1', 1, 60_000, 0);
    expect(rl.hit('login|2.2.2.2', 1, 60_000, 1).ok).toBe(true);
    expect(rl.hit('reset|1.1.1.1', 1, 60_000, 1).ok).toBe(true);
  });

  it('forgets expired windows so memory does not grow with every IP ever seen', () => {
    const rl = new RateLimiter();
    for (let i = 0; i < 1000; i++) rl.hit(`k${i}`, 5, 60_000, 0);
    expect(rl.size).toBe(1000);
    rl.hit('later', 5, 60_000, 120_000); // sweeps windows that ended
    expect(rl.size).toBe(1);
  });
});
