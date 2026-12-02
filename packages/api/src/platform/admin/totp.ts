// Authenticator codes (RFC 6238: HMAC-SHA1, 6 digits, 30 s steps), written with node:crypto only (no package).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SEC = 30;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s.toUpperCase().replace(/[\s=]/g, '')) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 20 random bytes, the size authenticator apps expect for SHA-1. */
export const newTotpSecret = (): Buffer => randomBytes(20);

function codeForStep(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(counter).digest();
  const offset = h[h.length - 1]! & 15;
  const bin = ((h[offset]! & 0x7f) << 24) | (h[offset + 1]! << 16) | (h[offset + 2]! << 8) | h[offset + 3]!;
  return String(bin % 1_000_000).padStart(6, '0');
}

/** The code valid at `unixSec`. */
export const totpAt = (secret: Buffer, unixSec: number): string =>
  codeForStep(secret, Math.floor(unixSec / STEP_SEC));

/**
 * Checks a typed code against the current step and one step either side (clock drift). Returns the step it matched,
 * or null. A step at or before `lastStep` is refused, so a code (or an older one) works once.
 */
export function verifyTotp(
  secret: Buffer,
  typed: string,
  unixSec: number,
  lastStep: number | null,
): number | null {
  const code = typed.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  const now = Math.floor(unixSec / STEP_SEC);
  let hit: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    if (lastStep !== null && step <= lastStep) continue;
    const a = Buffer.from(codeForStep(secret, step));
    if (timingSafeEqual(a, Buffer.from(code)) && hit === null) hit = step;
  }
  return hit;
}

export function otpauthUri(secret: Buffer, email: string): string {
  const issuer = encodeURIComponent('EziTrd Admin');
  return `otpauth://totp/${issuer}:${encodeURIComponent(email)}?secret=${base32Encode(secret)}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}
