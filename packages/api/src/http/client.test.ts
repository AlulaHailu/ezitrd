// Client IP inside Next.js, which does not see the TCP peer address (D-129 (b), docs/05 §2).
//   Client IP: X-Forwarded-For, counting TRUSTED_PROXY_HOPS entries from the right; 0 hops = header ignored.
import { describe, expect, it } from 'vitest';
import { clientIp } from './client';

const h = (o: Record<string, string>) => new Headers(o);

describe('clientIp', () => {
  it('0 hops: X-Forwarded-For is ignored completely (nobody in front of us appends it)', () => {
    expect(clientIp(h({ 'x-forwarded-for': '6.6.6.6' }), 0)).toBeNull();
  });

  it('1 hop: the entry our proxy appended (rightmost) is the client', () => {
    expect(clientIp(h({ 'x-forwarded-for': '203.0.113.9' }), 1)).toBe('203.0.113.9');
  });

  it('1 hop: entries a client put in front are ignored (spoofing changes nothing)', () => {
    expect(clientIp(h({ 'x-forwarded-for': '6.6.6.6, 7.7.7.7, 203.0.113.9' }), 1)).toBe('203.0.113.9');
  });

  it('2 hops: second from the right', () => {
    expect(clientIp(h({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 10.0.0.2' }), 2)).toBe('203.0.113.9');
  });

  it('fewer entries than hops, missing header or garbage -> null (unknown), never a client-chosen value', () => {
    expect(clientIp(h({ 'x-forwarded-for': '203.0.113.9' }), 2)).toBeNull();
    expect(clientIp(h({}), 1)).toBeNull();
    expect(clientIp(h({ 'x-forwarded-for': 'not-an-ip' }), 1)).toBeNull();
    expect(clientIp(h({ 'x-forwarded-for': '1.2.3.4, ' }), 1)).toBeNull();
  });

  it('normalises ports, brackets, IPv4-mapped IPv6 and case', () => {
    expect(clientIp(h({ 'x-forwarded-for': '203.0.113.9:51234' }), 1)).toBe('203.0.113.9');
    expect(clientIp(h({ 'x-forwarded-for': '[2001:DB8::1]:443' }), 1)).toBe('2001:db8::1');
    expect(clientIp(h({ 'x-forwarded-for': '::ffff:203.0.113.9' }), 1)).toBe('203.0.113.9');
    expect(clientIp(h({ 'x-forwarded-for': '2001:DB8::1' }), 1)).toBe('2001:db8::1');
  });
});
