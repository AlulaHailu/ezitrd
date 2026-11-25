// Passwords (Argon2id), one-time tokens and access tokens (JWT, HS256 pinned).
import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { jwtVerify, SignJWT } from 'jose';
import type { Config } from '../config';

/** Marker stored in app_user.password_hash for invited users who have not chosen a password yet. Never verifies. */
export const NO_PASSWORD = '!invite-pending';

export class Passwords {
  private dummyHash: Promise<string>;
  constructor(private readonly opts: Config['argon2']) {
    // Verified against when the email is unknown, so "no such user" takes as long as "wrong password".
    this.dummyHash = this.hash(randomBytes(16).toString('hex'));
  }

  hash(plain: string): Promise<string> {
    return argon2.hash(plain, {
      type: argon2.argon2id,
      memoryCost: this.opts.memoryCost,
      timeCost: this.opts.timeCost,
    });
  }

  /** Constant-ish time: always runs one Argon2 verification, whatever the stored value is. */
  async verify(stored: string | null, plain: string): Promise<boolean> {
    if (!stored || stored.startsWith('!')) {
      await argon2.verify(await this.dummyHash, plain).catch(() => false);
      return false;
    }
    return argon2.verify(stored, plain).catch(() => false);
  }

  needsRehash(stored: string): boolean {
    return argon2.needsRehash(stored, { memoryCost: this.opts.memoryCost, timeCost: this.opts.timeCost });
  }
}

/** Random URL-safe token (sent to the user) and its SHA-256 hash (stored). */
export function newOneTimeToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256(token) };
}

export function sha256(v: string): string {
  return createHash('sha256').update(v).digest('hex');
}

export interface AccessClaims {
  sub: string; // user id
  tid: string; // tenant id
  rid: string; // role id
  ver: number; // app_user.token_version
  sid: string; // session = user_session.family_id (D-83 idle timeout is checked on every request)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISSUER = 'ezitrd';
const AUDIENCE = 'ezitrd-api';

export async function signAccessToken(config: Config, c: AccessClaims): Promise<string> {
  return new SignJWT({ tid: c.tid, rid: c.rid, ver: c.ver, sid: c.sid })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(c.sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${config.accessTokenTtlSec}s`)
    .sign(config.jwtSecret);
}

/** Returns null for anything invalid: bad signature, other algorithm, expired, wrong issuer/audience, bad claims. */
export async function verifyAccessToken(config: Config, token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, config.jwtSecret, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    const { sub, tid, rid, ver, sid } = payload as Record<string, unknown>;
    if (
      typeof sub !== 'string' ||
      typeof tid !== 'string' ||
      typeof rid !== 'string' ||
      typeof ver !== 'number' ||
      typeof sid !== 'string' ||
      !UUID.test(sid)
    ) {
      return null;
    }
    return { sub, tid, rid, ver, sid };
  } catch {
    return null;
  }
}
