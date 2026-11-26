// B4: a real sending service needs a login, and the password must never travel in clear.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { smtpOptions } from './mail';

const config = (o: Record<string, string | undefined>) =>
  loadConfig({
    JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
    SMTP_USER: undefined,
    SMTP_PASSWORD: undefined,
    SMTP_SECURE: undefined,
    ...o,
  });

describe('SMTP options', () => {
  it('no login (Mailpit): plain SMTP, no auth', () => {
    const o = smtpOptions(config({ SMTP_HOST: 'localhost', SMTP_PORT: '1025' }));
    expect(o).toEqual({ host: 'localhost', port: 1025, secure: false });
  });

  it('login on 587: STARTTLS is required before the password is sent', () => {
    const o = smtpOptions(
      config({ SMTP_HOST: 'mail.example.com', SMTP_PORT: '587', SMTP_USER: 'u', SMTP_PASSWORD: 'p' }),
    );
    expect(o).toEqual({
      host: 'mail.example.com',
      port: 587,
      secure: false,
      auth: { user: 'u', pass: 'p' },
      requireTLS: true,
    });
  });

  it('login on 465: TLS from the start', () => {
    const o = smtpOptions(
      config({ SMTP_PORT: '465', SMTP_USER: 'u', SMTP_PASSWORD: 'p', SMTP_SECURE: 'true' }),
    );
    expect(o).toMatchObject({ port: 465, secure: true, requireTLS: false });
  });
});
