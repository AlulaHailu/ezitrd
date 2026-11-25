// Cookie header reading and Set-Cookie writing (replaces @fastify/cookie, D-127).
// The only cookie today is the refresh token: host-only (never a Domain attribute, docs/05 §2.6) and a
// browser-session cookie (no Max-Age/Expires, D-83).

export interface CookieOptions {
  path: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'lax' | 'strict';
}

// RFC 6265 token characters for a cookie name.
const NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** Cookie header -> { name: value }. First occurrence of a name wins. No prototype keys. */
export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!header) return out;
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    if (!name || name in out) continue;
    let value = pair.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

function attributes(o: CookieOptions): string {
  return (
    (o.httpOnly ? '; HttpOnly' : '') +
    (o.secure ? '; Secure' : '') +
    (o.sameSite ? `; SameSite=${o.sameSite === 'lax' ? 'Lax' : 'Strict'}` : '')
  );
}

function checkName(name: string): void {
  if (!NAME_RE.test(name)) throw new Error(`Invalid cookie name: ${name}`);
}

export function setCookieHeader(name: string, value: string, o: CookieOptions): string {
  checkName(name);
  return `${name}=${encodeURIComponent(value)}; Path=${o.path}${attributes(o)}`;
}

/** Same name, path and flags as when it was set, expired now. */
export function clearCookieHeader(name: string, o: CookieOptions): string {
  checkName(name);
  return `${name}=; Path=${o.path}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${attributes(o)}`;
}
