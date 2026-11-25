// Router that replaces Fastify's (D-127). Same URL patterns as the route table ('/api/stores/:id').
import { describe, expect, it } from 'vitest';
import { createRouter } from './router';

const r = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string) => ({
  method,
  url,
  name: `${method} ${url}`,
});

describe('createRouter', () => {
  const router = createRouter([
    r('GET', '/api/stores'),
    r('POST', '/api/stores'),
    r('GET', '/api/stores/:id'),
    r('PATCH', '/api/stores/:id'),
    r('POST', '/api/purchases/:id/post'),
    r('GET', '/api/stock/:id'),
    r('GET', '/api/stock/valuation'),
  ]);

  it('matches a static path', () => {
    const m = router.match('GET', '/api/stores');
    expect(m && m.def.name).toBe('GET /api/stores');
    expect(m && m.params).toEqual({});
  });

  it('picks the route by method on the same path', () => {
    expect(router.match('POST', '/api/stores')?.def.name).toBe('POST /api/stores');
  });

  it('extracts and decodes path parameters', () => {
    const m = router.match('PATCH', '/api/stores/abc%20d');
    expect(m?.def.name).toBe('PATCH /api/stores/:id');
    expect(m?.params).toEqual({ id: 'abc d' });
    expect(router.match('POST', '/api/purchases/9f1/post')?.params).toEqual({ id: '9f1' });
  });

  it('prefers a static segment over a parameter, whatever the table order', () => {
    expect(router.match('GET', '/api/stock/valuation')?.def.name).toBe('GET /api/stock/valuation');
    expect(router.match('GET', '/api/stock/other')?.def.name).toBe('GET /api/stock/:id');
  });

  it('unknown path -> null', () => {
    expect(router.match('GET', '/api/nope')).toBeNull();
    expect(router.match('GET', '/api/stores/1/2')).toBeNull();
  });

  it('wrong method -> null (answered as 404, like Fastify)', () => {
    expect(router.match('DELETE', '/api/stores')).toBeNull();
  });

  it('is strict about trailing slashes and empty segments, like Fastify', () => {
    expect(router.match('GET', '/api/stores/')).toBeNull();
    expect(router.match('GET', '/api//stores')).toBeNull();
    expect(router.match('GET', '/api/stores//')).toBeNull();
  });

  it('a parameter never matches an empty segment', () => {
    expect(router.match('GET', '/api/stores/')).toBeNull();
  });

  it('bad percent-encoding in a parameter -> BadPath error', () => {
    expect(() => router.match('GET', '/api/stores/%E0%A4%A')).toThrow(/bad path/i);
  });

  it('refuses two routes with the same method and pattern', () => {
    expect(() => createRouter([r('GET', '/api/x/:id'), r('GET', '/api/x/:other')])).toThrow(/duplicate/i);
  });
});
