// A production server must not start with dev settings that only show up later as broken email links,
// emails that never leave the log, or no tenant found at all (D-145).
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const prod = (o: Record<string, string | undefined> = {}) =>
  loadConfig({
    NODE_ENV: 'production',
    JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890-abcdefgh',
    PUBLIC_WEB_URL: 'https://ezitrd.com',
    MAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'smtp.example.net',
    SMTP_PORT: '587',
    SMTP_USER: 'apikey',
    SMTP_PASSWORD: 'secret',
    MAIL_FROM: 'EziTrd <no-reply@ezitrd.com>',
    COOKIE_SECURE: undefined,
    ALLOW_LOCAL_SETTINGS: undefined,
    ...o,
  });

describe('production settings check', () => {
  it('starts with complete production settings', () => {
    const c = prod();
    expect(c.env).toBe('production');
    expect(c.cookieSecure).toBe(true);
  });

  it.each([
    ['address on localhost', { PUBLIC_WEB_URL: 'https://localhost:3000' }, /PUBLIC_WEB_URL must be the real address/],
    ['address unset', { PUBLIC_WEB_URL: undefined }, /PUBLIC_WEB_URL/],
    ['links over http', { PUBLIC_WEB_URL: 'http://ezitrd.com' }, /https:\/\//],
    ['console mail', { MAIL_TRANSPORT: 'console' }, /MAIL_TRANSPORT/],
    ['mail transport unset', { MAIL_TRANSPORT: undefined }, /MAIL_TRANSPORT/],
    ['SMTP host unset', { SMTP_HOST: undefined }, /SMTP_HOST/],
    ['SMTP without login', { SMTP_USER: undefined }, /SMTP_USER/],
    ['dev sender', { MAIL_FROM: undefined }, /MAIL_FROM/],
    ['insecure cookies', { COOKIE_SECURE: 'false' }, /COOKIE_SECURE/],
    ['short JWT secret', { JWT_SECRET: 'x'.repeat(40) }, /JWT_SECRET/],
  ])('refuses %s', (_name, o, message) => {
    expect(() => prod(o)).toThrow(message);
  });

  it('lists every problem at once', () => {
    expect(() => prod({ PUBLIC_WEB_URL: undefined, MAIL_TRANSPORT: 'console' })).toThrow(
      /PUBLIC_WEB_URL[\s\S]*MAIL_TRANSPORT/,
    );
  });

  it('allows local settings for a production build on this PC when asked (browser tests, load check)', () => {
    const c = prod({
      ALLOW_LOCAL_SETTINGS: 'true',
      PUBLIC_WEB_URL: 'http://localhost:3100/',
      MAIL_TRANSPORT: 'console',
      SMTP_USER: undefined,
    });
    expect(c.publicWebUrl).toBe('http://localhost:3100'); // trailing slash dropped
  });

  it('refuses ALLOW_LOCAL_SETTINGS on a real domain (it must never switch the check off on the server)', () => {
    expect(() => prod({ ALLOW_LOCAL_SETTINGS: 'true', MAIL_TRANSPORT: 'console' })).toThrow(/ALLOW_LOCAL_SETTINGS/);
  });

  it('does not check development or test settings', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'development',
        JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
        MAIL_TRANSPORT: 'console',
      }),
    ).not.toThrow();
  });
});

describe('app pool size', () => {
  it('defaults to 10 and follows PG_APP_POOL_MAX (small managed database plans)', () => {
    expect(prod({ PG_APP_POOL_MAX: undefined }).appPoolMax).toBe(10);
    expect(prod({ PG_APP_POOL_MAX: '4' }).appPoolMax).toBe(4);
    expect(() => prod({ PG_APP_POOL_MAX: '0' })).toThrow();
  });
});

describe('platform admin console settings (D-153)', () => {
  const J = 'a'.repeat(32);
  const K = 'b'.repeat(32);
  const base = { JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890' };
  it('is off when neither secret is set', () => {
    expect(loadConfig({ ...base, PLATFORM_JWT_SECRET: '', PLATFORM_TOTP_KEY: '' }).platformAdmin).toBeNull();
  });
  it('is on with two different long secrets', () => {
    const c = loadConfig({ ...base, PLATFORM_JWT_SECRET: J, PLATFORM_TOTP_KEY: K });
    expect(c.platformAdmin?.jwtSecret.length).toBe(32);
    expect(c.platformAdmin?.totpKey.length).toBe(32); // sha-256 of the key text
  });
  it.each([
    ['only one set', { PLATFORM_JWT_SECRET: J, PLATFORM_TOTP_KEY: '' }, /PLATFORM_TOTP_KEY/],
    ['short', { PLATFORM_JWT_SECRET: 'short', PLATFORM_TOTP_KEY: K }, /PLATFORM_JWT_SECRET must be at least/],
    ['same as the business secret', { PLATFORM_JWT_SECRET: base.JWT_SECRET, PLATFORM_TOTP_KEY: K }, /must differ from JWT_SECRET/],
    ['both the same', { PLATFORM_JWT_SECRET: J, PLATFORM_TOTP_KEY: J }, /must differ/],
  ])('refuses %s', (_n, o, message) => {
    expect(() => loadConfig({ ...base, ...o })).toThrow(message);
  });
});
