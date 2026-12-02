import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, newTotpSecret, otpauthUri, totpAt, verifyTotp } from './totp';

// RFC 6238 appendix B, SHA-1, secret "12345678901234567890", 8 digits there; we use 6, the last 6 digits agree.
const RFC_SECRET = Buffer.from('12345678901234567890');

describe('totp (RFC 6238)', () => {
  it('matches the RFC test vectors (6 digits)', () => {
    expect(totpAt(RFC_SECRET, 59)).toBe('287082');
    expect(totpAt(RFC_SECRET, 1111111109)).toBe('081804');
    expect(totpAt(RFC_SECRET, 1111111111)).toBe('050471');
    expect(totpAt(RFC_SECRET, 1234567890)).toBe('005924');
    expect(totpAt(RFC_SECRET, 2000000000)).toBe('279037');
  });

  it('base32 round-trips and matches a known value', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    const s = newTotpSecret();
    expect(base32Decode(base32Encode(s)).equals(s)).toBe(true);
    expect(s.length).toBe(20);
  });

  it('accepts the current and the neighbouring step, returns the step, refuses others', () => {
    const now = 1_700_000_000;
    const step = Math.floor(now / 30);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now), now, null)).toBe(step);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now - 30), now, null)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now + 30), now, null)).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now - 90), now, null)).toBeNull();
    expect(verifyTotp(RFC_SECRET, '000000', now, null)).toBeNull();
  });

  it('a code cannot be used twice: steps at or before the last accepted one are refused', () => {
    const now = 1_700_000_000;
    const step = Math.floor(now / 30);
    const code = totpAt(RFC_SECRET, now);
    expect(verifyTotp(RFC_SECRET, code, now, step)).toBeNull();
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now - 30), now, step)).toBeNull();
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now + 30), now, step)).toBe(step + 1);
  });

  it('ignores spaces and refuses anything that is not 6 digits', () => {
    const now = 1_700_000_000;
    const code = totpAt(RFC_SECRET, now);
    expect(verifyTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now, null)).not.toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef', '12345a'])
      expect(verifyTotp(RFC_SECRET, bad, now, null)).toBeNull();
  });

  it('builds the otpauth link an authenticator app reads', () => {
    const u = otpauthUri(Buffer.from('foobar'), 'a@b.co');
    expect(u).toBe(
      'otpauth://totp/EziTrd%20Admin:a%40b.co?secret=MZXW6YTBOI&issuer=EziTrd%20Admin&algorithm=SHA1&digits=6&period=30',
    );
  });
});
