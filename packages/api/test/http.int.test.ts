// HTTP behaviour the move from Fastify into Next.js (D-127) had to keep exactly. Written against the Fastify app
// first (step 1 of docs/plans/backend-into-nextjs.md); since step 2 the same tests run against handle().
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, newTenant, startTestApp, type TestEnv, type TestTenant } from './helpers';

let env: TestEnv;
let t: TestTenant;

beforeAll(async () => {
  env = await startTestApp();
  t = await newTenant(env);
});
afterAll(async () => env?.close());

const NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Not found' } };

describe('routing', () => {
  it('unknown /api path -> 404 with the standard body', async () => {
    const res = await call(env.app, { url: '/api/nope', host: t.host, token: t.admin.token });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(NOT_FOUND);
  });

  it('known path, wrong method -> the same 404', async () => {
    const res = await call(env.app, { method: 'DELETE', url: '/api/me', host: t.host, token: t.admin.token });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(NOT_FOUND);
  });

  it('any host gets the same answers: the host chooses nothing (D-152)', async () => {
    for (const host of ['ezitrd.test', 'nobody.ezitrd.test', t.host]) {
      const pub = await call(env.app, { url: '/api/public/branding', host });
      expect(pub.statusCode).toBe(200);
      expect(Object.keys(pub.json())).toEqual(['languages']);
      const me = await call(env.app, { url: '/api/me', host, token: t.admin.token });
      expect(me.json().tenant.subdomain).toBe(t.subdomain);
    }
  });

  it('path parameters arrive decoded and are still validated (bad uuid -> 400)', async () => {
    const res = await call(env.app, {
      url: '/api/stores/not%20a%20uuid',
      host: t.host,
      token: t.admin.token,
    });
    expect(res.statusCode).toBe(400);
  });

  it('query strings reach the route (search)', async () => {
    const res = await call(env.app, {
      url: '/api/vendors?q=zz-no-match',
      host: t.host,
      token: t.admin.token,
    });
    expect(res.statusCode).toBe(200);
  });
});

describe('request bodies', () => {
  const post = (rawBody: string | Buffer, contentType: string) =>
    call(env.app, {
      method: 'POST',
      url: '/api/stores',
      host: t.host,
      token: t.admin.token,
      rawBody,
      headers: { 'content-type': contentType },
    });

  it('bad JSON -> 400 BAD_REQUEST, nothing created', async () => {
    const res = await post('{"name":', 'application/json');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_REQUEST');
  });

  it('prototype poisoning in JSON -> 400', async () => {
    const res = await post('{"name":"S","__proto__":{"admin":true}}', 'application/json');
    expect(res.statusCode).toBe(400);
  });

  it('body over 256 KB -> 413', async () => {
    const res = await post(JSON.stringify({ name: 'x'.repeat(300 * 1024) }), 'application/json');
    expect(res.statusCode).toBe(413);
  });

  it('unsupported content type -> 415', async () => {
    const res = await post('<store/>', 'application/xml');
    expect(res.statusCode).toBe(415);
  });

  it('a POST with no body at all reaches the route (refresh without a cookie -> 401, not 400)', async () => {
    const res = await call(env.app, { method: 'POST', url: '/api/auth/refresh', host: t.host });
    expect(res.statusCode).toBe(401);
  });
});

describe('logo upload limits', () => {
  const boundary = '----ezitrdhttp';
  const upload = (field: string, content: Buffer) =>
    call(env.app, {
      method: 'POST',
      url: '/api/settings/logo',
      host: t.host,
      token: t.admin.token,
      rawBody: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="l.png"\r\nContent-Type: image/png\r\n\r\n`,
        ),
        content,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });

  it('file over 1 MB -> 413 FILE_TOO_LARGE', async () => {
    const res = await upload('file', Buffer.alloc(1024 * 1024 + 10));
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('FILE_TOO_LARGE');
  });

  it('wrong field name -> 400', async () => {
    expect((await upload('picture', Buffer.from('x'))).statusCode).toBe(400);
  });

  it('JSON instead of multipart -> 400', async () => {
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/settings/logo',
      host: t.host,
      token: t.admin.token,
      body: { file: 'x' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('response headers', () => {
  it('every API answer carries nosniff, same-origin referrer, no framing and no-store', async () => {
    for (const res of [
      await call(env.app, { url: '/api/me', host: t.host, token: t.admin.token }),
      await call(env.app, { url: '/api/nope', host: t.host }),
      await call(env.app, { url: '/api/me', host: t.host }), // 401
    ]) {
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('same-origin');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('a 429 carries Retry-After (the browser waits for it, D-122)', async () => {
    const ip = '10.77.77.77';
    let res;
    for (let i = 0; i < 6; i++)
      res = await call(env.app, {
        method: 'POST',
        url: '/api/auth/forgot-password',
        host: t.host,
        ip,
        body: { email: 'nobody@example.com' },
      });
    expect(res!.statusCode).toBe(429);
    expect(res!.json().error.code).toBe('RATE_LIMITED');
    expect(Number(res!.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('a client cannot dodge the limit by writing its own X-Forwarded-For entries (D-129)', async () => {
    // TRUSTED_PROXY_HOPS=1: only the right-most entry (the one our proxy appends) counts.
    let res;
    for (let i = 0; i < 6; i++)
      res = await call(env.app, {
        method: 'POST',
        url: '/api/auth/forgot-password',
        host: t.host,
        ip: `198.51.100.${i}, 10.88.88.88`,
        body: { email: 'nobody@example.com' },
      });
    expect(res!.statusCode).toBe(429);
  });
});

describe('health', () => {
  it('/health answers without a tenant', async () => {
    const res = await call(env.app, { url: '/health', host: '127.0.0.1:3000' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('/health/db answers without a tenant after asking the database (B5)', async () => {
    const res = await call(env.app, { url: '/health/db', host: '127.0.0.1:3000' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, db: true });
  });
});
