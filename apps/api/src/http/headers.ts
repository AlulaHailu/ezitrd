// Headers on every API response (docs/05 §7). API answers are never cached unless a route sets its own
// cache-control (the public logo), so neither the browser, Next.js nor a proxy can hand one tenant's or
// user's answer to another.
export function applySecurityHeaders(h: Headers): Headers {
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'same-origin');
  h.set('x-frame-options', 'DENY');
  if (!h.has('cache-control')) h.set('cache-control', 'no-store');
  return h;
}
