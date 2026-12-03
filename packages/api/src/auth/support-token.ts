// Support tokens (D-153 step 7, plan §3.9). EziTrd staff open a business READ-ONLY, only while the business's Admin
// has an open grant. The console issues the token (platform side, after checking the grant); business routes accept
// it in place of an access token. Signed with the console secret (PLATFORM_JWT_SECRET) but its own audience and `use`,
// so it never verifies as a console token or as a business access token, and neither of those verifies as this.
import { jwtVerify, SignJWT } from 'jose';

const ISSUER = 'ezitrd';
const AUDIENCE = 'ezitrd-support';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** At most 15 minutes, never past the grant's end; the support tab renews it while the grant lasts. */
export const SUPPORT_TTL_SEC = 15 * 60;

export interface SupportClaims {
  staffId: string;
  staffName: string;
  tenantId: string;
  grantId: string;
}

export async function signSupportToken(
  secret: Uint8Array,
  c: SupportClaims,
  ttlSec: number,
): Promise<string> {
  return new SignJWT({ use: 'support', tid: c.tenantId, gid: c.grantId, nm: c.staffName })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(c.staffId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${Math.max(1, Math.floor(ttlSec))}s`)
    .sign(secret);
}

/** Null for anything invalid: signature, algorithm, expiry, audience, kind of token, claims. */
export async function verifySupportToken(secret: Uint8Array, token: string): Promise<SupportClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    const { use, sub, tid, gid, nm } = payload as Record<string, unknown>;
    if (
      use !== 'support' ||
      typeof sub !== 'string' ||
      !UUID.test(sub) ||
      typeof tid !== 'string' ||
      !UUID.test(tid) ||
      typeof gid !== 'string' ||
      !UUID.test(gid) ||
      typeof nm !== 'string'
    )
      return null;
    return { staffId: sub, tenantId: tid, grantId: gid, staffName: nm.slice(0, 200) };
  } catch {
    return null;
  }
}
