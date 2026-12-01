import { describe, expect, it } from 'vitest';
import { libpqSslMode } from './backup';

describe('libpqSslMode', () => {
  it('maps the Node-only no-verify to libpq require (encrypted, certificate not checked)', () => {
    expect(libpqSslMode('no-verify')).toBe('require');
  });
  it('passes every libpq mode and an unset value through', () => {
    for (const m of ['disable', 'prefer', 'require', 'verify-ca', 'verify-full']) expect(libpqSslMode(m)).toBe(m);
    expect(libpqSslMode(undefined)).toBeUndefined();
  });
});
