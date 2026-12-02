import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  signAccess,
  signChallenge,
  verifyAccess,
  verifyChallenge,
} from './tokens';

const secret = new TextEncoder().encode('p'.repeat(40));
const other = new TextEncoder().encode('q'.repeat(40));
const ID = '11111111-1111-4111-8111-111111111111';
const SID = '22222222-2222-4222-8222-222222222222';

describe('console tokens', () => {
  it('verifies its own access token', async () => {
    expect(await verifyAccess(secret, await signAccess(secret, ID, SID))).toEqual({ adminId: ID, sid: SID });
  });
  it('refuses another secret, garbage, and a challenge used as an access token (and the other way)', async () => {
    const access = await signAccess(secret, ID, SID);
    const challenge = await signChallenge(secret, ID);
    expect(await verifyAccess(other, access)).toBeNull();
    expect(await verifyAccess(secret, 'garbage')).toBeNull();
    expect(await verifyAccess(secret, challenge)).toBeNull();
    expect(await verifyChallenge(secret, access)).toBeNull();
    expect(await verifyChallenge(secret, challenge)).toEqual({ adminId: ID });
  });
  it('refuses a token for another audience (a business token) even with the same secret', async () => {
    const business = await new SignJWT({ use: 'access', sid: SID })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(ID)
      .setIssuer('ezitrd')
      .setAudience('ezitrd-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(secret);
    expect(await verifyAccess(secret, business)).toBeNull();
  });
  it('encrypts a secret so it round-trips only with the same key', () => {
    const key = Buffer.alloc(32, 7);
    const plain = Buffer.from('hello authenticator');
    const stored = encryptSecret(key, plain);
    expect(stored).not.toContain('hello');
    expect(decryptSecret(key, stored).equals(plain)).toBe(true);
    expect(encryptSecret(key, plain)).not.toBe(stored); // fresh IV each time
    expect(() => decryptSecret(Buffer.alloc(32, 8), stored)).toThrow();
  });
});
