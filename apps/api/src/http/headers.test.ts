// Headers every API response carries (today an onSend hook in app.ts). no-store is new (D-129 plan, risk 2):
// API answers must never be cached by the browser, Next.js or a proxy, except where a route says otherwise.
import { describe, expect, it } from 'vitest';
import { applySecurityHeaders } from './headers';

describe('applySecurityHeaders', () => {
  it('adds nosniff, same-origin referrer, no framing, no-store', () => {
    const h = applySecurityHeaders(new Headers());
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(h.get('referrer-policy')).toBe('same-origin');
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('cache-control')).toBe('no-store');
  });

  it("keeps a route's own cache-control (the public logo)", () => {
    const h = applySecurityHeaders(new Headers({ 'cache-control': 'public, max-age=86400' }));
    expect(h.get('cache-control')).toBe('public, max-age=86400');
  });
});
