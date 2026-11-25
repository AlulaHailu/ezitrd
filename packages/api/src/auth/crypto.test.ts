// D-128: Argon2id at the OWASP setting (19 MiB, 2 passes) instead of the library default (64 MiB, 3 passes),
// so a sign-in fits the 256 MiB app. Hashes made with the old cost must keep working; sign-in re-hashes them.
import argon2 from 'argon2';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { Passwords } from './crypto';

const config = (o: Record<string, string | undefined> = {}) =>
  loadConfig({ JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890', ...o });

describe('Argon2 cost (D-128)', () => {
  it('defaults to 19 MiB and 2 passes', () => {
    const c = config({ ARGON2_MEMORY_KIB: undefined, ARGON2_TIME_COST: undefined });
    expect(c.argon2).toEqual({ memoryCost: 19456, timeCost: 2 });
  });

  it('a hash made at the old cost (64 MiB, 3 passes) still verifies and is marked for re-hashing', async () => {
    const old = await argon2.hash('correct horse battery', {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
    });
    const p = new Passwords({ memoryCost: 19456, timeCost: 2 });
    expect(await p.verify(old, 'correct horse battery')).toBe(true);
    expect(await p.verify(old, 'wrong')).toBe(false);
    expect(p.needsRehash(old)).toBe(true);
    const fresh = await p.hash('correct horse battery');
    expect(fresh).toContain('m=19456,t=2');
    expect(p.needsRehash(fresh)).toBe(false);
  });
});
