// A production server must not start with dev settings that only show up later as broken email links,
// emails that never leave the log, or no tenant found at all (D-145).
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const prod = (o: Record<string, string | undefined> = {}) =>
  loadConfig({
    NODE_ENV: 'production',
    JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890-abcdefgh',
    BASE_DOMAIN: 'ezitrd.com',
    PUBLIC_WEB_URL_TEMPLATE: 'https://{subdomain}.ezitrd.com',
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
    ['BASE_DOMAIN', { BASE_DOMAIN: 'localhost' }, /BASE_DOMAIN/],
    ['BASE_DOMAIN unset', { BASE_DOMAIN: undefined }, /BASE_DOMAIN/],
    ['links over http', { PUBLIC_WEB_URL_TEMPLATE: 'http://{subdomain}.ezitrd.com' }, /PUBLIC_WEB_URL_TEMPLATE/],
    ['links unset', { PUBLIC_WEB_URL_TEMPLATE: undefined }, /PUBLIC_WEB_URL_TEMPLATE/],
    ['links without subdomain', { PUBLIC_WEB_URL_TEMPLATE: 'https://ezitrd.com' }, /\{subdomain\}/],
    ['links on another domain', { PUBLIC_WEB_URL_TEMPLATE: 'https://{subdomain}.other.com' }, /BASE_DOMAIN/],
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
    expect(() => prod({ BASE_DOMAIN: 'localhost', MAIL_TRANSPORT: 'console' })).toThrow(
      /BASE_DOMAIN[\s\S]*MAIL_TRANSPORT/,
    );
  });

  it('allows local settings for a production build on this PC when asked (browser tests, load check)', () => {
    const c = prod({
      ALLOW_LOCAL_SETTINGS: 'true',
      BASE_DOMAIN: 'localhost',
      PUBLIC_WEB_URL_TEMPLATE: 'http://{subdomain}.localhost:3100',
      MAIL_TRANSPORT: 'console',
      SMTP_USER: undefined,
    });
    expect(c.baseDomain).toBe('localhost');
  });

  it('refuses ALLOW_LOCAL_SETTINGS on a real domain (it must never switch the check off on the server)', () => {
    expect(() => prod({ ALLOW_LOCAL_SETTINGS: 'true', MAIL_TRANSPORT: 'console' })).toThrow(/ALLOW_LOCAL_SETTINGS/);
  });

  it('does not check development or test settings', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'development',
        JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
        BASE_DOMAIN: 'localhost',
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
