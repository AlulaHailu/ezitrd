// Console tokens (D-153). Own signing secret (PLATFORM_JWT_SECRET) and audience, so a business token never verifies
// here and a console token never verifies on a business route (the business side uses JWT_SECRET and 'ezitrd-api').
// Two uses, told apart by the `use` claim: 'access' (15 min, sent as Bearer) and 'mfa' (5 min, between the password
// step and the code step; proves only that the password was right).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';

const ISSUER = 'ezitrd';
const AUDIENCE = 'ezitrd-platform';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ACCESS_TTL_SEC = 15 * 60;
export const CHALLENGE_TTL_SEC = 5 * 60;

async function sign(
  secret: Uint8Array,
  use: 'access' | 'mfa',
  sub: string,
  extra: Record<string, string>,
  ttl: number,
) {
  return new SignJWT({ use, ...extra })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(secret);
}

export const signAccess = (secret: Uint8Array, adminId: string, sid: string) =>
  sign(secret, 'access', adminId, { sid }, ACCESS_TTL_SEC);
export const signChallenge = (secret: Uint8Array, adminId: string) =>
  sign(secret, 'mfa', adminId, {}, CHALLENGE_TTL_SEC);

async function verify(secret: Uint8Array, token: string, use: 'access' | 'mfa') {
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (payload.use !== use || typeof payload.sub !== 'string' || !UUID.test(payload.sub)) return null;
    return payload as { sub: string; sid?: unknown };
  } catch {
    return null;
  }
}

/** { adminId, sid } or null for anything invalid (signature, algorithm, expiry, audience, wrong kind of token). */
export async function verifyAccess(secret: Uint8Array, token: string) {
  const p = await verify(secret, token, 'access');
  if (!p || typeof p.sid !== 'string' || !UUID.test(p.sid)) return null;
  return { adminId: p.sub, sid: p.sid };
}
export async function verifyChallenge(secret: Uint8Array, token: string) {
  const p = await verify(secret, token, 'mfa');
  return p ? { adminId: p.sub } : null;
}

// Authenticator secrets are stored encrypted (AES-256-GCM, key from PLATFORM_TOTP_KEY): a copy of the database alone
// cannot make codes. Format: v1.<iv>.<tag>.<ciphertext>, base64url.
export function encryptSecret(key: Buffer, plain: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(key: Buffer, stored: string): Buffer {
  const [v, iv, tag, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('unknown secret format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
}
