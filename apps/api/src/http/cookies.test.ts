// Cookie reading/writing that replaces @fastify/cookie (D-127). Same flags as today (docs/05 §2.6).
import { describe, expect, it } from 'vitest';
import { clearCookieHeader, parseCookies, setCookieHeader } from './cookies';

describe('parseCookies', () => {
  it('reads name=value pairs', () => {
    expect(parseCookies('a=1; ezitrd_rt=abc_DEF-9; b=two')).toEqual({
      a: '1',
      ezitrd_rt: 'abc_DEF-9',
      b: 'two',
    });
  });

  it('missing or empty header -> {}', () => {
    expect(parseCookies(null)).toEqual({});
    expect(parseCookies('')).toEqual({});
  });

  it('decodes percent-encoding and strips quotes', () => {
    expect(parseCookies('x=a%20b; y="q"')).toEqual({ x: 'a b', y: 'q' });
  });

  it('keeps the FIRST of duplicate names (most specific path is sent first)', () => {
    expect(parseCookies('rt=first; rt=second')).toEqual({ rt: 'first' });
  });

  it('ignores junk without failing', () => {
    expect(parseCookies('novalue; =x; ok=1; bad=%E0%A4%A')).toEqual({ ok: '1', bad: '%E0%A4%A' });
  });

  it('never creates prototype keys', () => {
    const c = parseCookies('__proto__=x; constructor=y');
    expect(Object.getPrototypeOf(c)).toBe(null);
    expect(c.__proto__).toBe('x');
  });
});

describe('setCookieHeader', () => {
  it('writes a host-only browser-session cookie with the refresh flags', () => {
    const h = setCookieHeader('ezitrd_rt', 'tok', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api/auth',
    });
    expect(h).toBe('ezitrd_rt=tok; Path=/api/auth; HttpOnly; Secure; SameSite=Lax');
    expect(h).not.toMatch(/domain|expires|max-age/i);
  });

  it('omits Secure when not asked (local http dev)', () => {
    expect(setCookieHeader('a', 'b', { httpOnly: true, secure: false, sameSite: 'lax', path: '/' })).toBe(
      'a=b; Path=/; HttpOnly; SameSite=Lax',
    );
  });

  it('percent-encodes the value', () => {
    expect(setCookieHeader('a', 'x y;z', { path: '/' })).toBe('a=x%20y%3Bz; Path=/');
  });

  it('refuses an invalid cookie name', () => {
    expect(() => setCookieHeader('bad name', 'v', { path: '/' })).toThrow();
    expect(() => setCookieHeader('a;b', 'v', { path: '/' })).toThrow();
  });
});

describe('clearCookieHeader', () => {
  it('expires the cookie at once with the same path and flags', () => {
    const h = clearCookieHeader('ezitrd_rt', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api/auth',
    });
    expect(h).toBe(
      'ezitrd_rt=; Path=/api/auth; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax',
    );
  });
});
