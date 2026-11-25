// Host and client IP for a request handled inside Next.js (D-129, docs/05 §2).
// A Next.js route handler does not see the TCP peer address, so "trust X-Forwarded-* only from a listed proxy"
// (what Fastify's trustProxy did) is not possible. Instead:
//   - Tenant: the Host header only. X-Forwarded-Host is read only when TRUST_FORWARDED_HOST is on, for a front
//     proxy known to rewrite Host (ask the host first).
//   - Client IP: from X-Forwarded-For, counting TRUSTED_PROXY_HOPS entries from the right. Each proxy APPENDS the
//     address it saw, so the entry our nearest trusted proxy added cannot be chosen by the client; anything the
//     client wrote sits further left and is ignored. 0 hops (nothing in front of us) = header ignored.
import { isIP } from 'node:net';

const lastEntry = (v: string) => v.split(',').at(-1)!.trim();

export function requestHost(headers: Headers, trustForwardedHost: boolean): string {
  if (trustForwardedHost) {
    const fwd = headers.get('x-forwarded-host');
    if (fwd && lastEntry(fwd)) return lastEntry(fwd);
  }
  return headers.get('host') ?? '';
}

/** '1.2.3.4:5678' -> '1.2.3.4'; '[::1]:443' -> '::1'; '::ffff:1.2.3.4' -> '1.2.3.4'; junk -> null. */
function normaliseIp(raw: string): string | null {
  let s = raw.trim();
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracket) s = bracket[1]!;
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  s = s.toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(\.\d{1,3}){3})$/.exec(s);
  if (mapped) s = mapped[1]!;
  return isIP(s) ? s : null;
}

/** The client's IP, or null when unknown (no trusted proxy, header missing or too short, not an IP). */
export function clientIp(headers: Headers, trustedProxyHops: number): string | null {
  if (trustedProxyHops <= 0) return null;
  const header = headers.get('x-forwarded-for');
  if (!header) return null;
  const entries = header.split(',');
  if (entries.length < trustedProxyHops) return null;
  return normaliseIp(entries[entries.length - trustedProxyHops]!);
}
