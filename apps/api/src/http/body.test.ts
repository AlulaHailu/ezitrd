// Request body, query and upload reading that replaces Fastify's parsers and @fastify/multipart (D-127).
// Status codes match what Fastify answered (app.ts error handler): bad JSON 400, too large 413,
// unknown content type 415; logo too large 413 FILE_TOO_LARGE.
import { describe, expect, it } from 'vitest';
import { HttpError } from './errors';
import { parseQuery, readBody, readUpload } from './body';

const LIMIT = 256 * 1024;

function req(body: RequestInit['body'], headers: Record<string, string> = {}, method = 'POST'): Request {
  return new Request('http://a.ezitrd.test/api/x', { method, body, headers, duplex: 'half' } as RequestInit);
}

async function errorOf(p: Promise<unknown>): Promise<HttpError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpError) return e;
    throw e;
  }
  throw new Error('expected an HttpError');
}

describe('readBody', () => {
  it('parses JSON', async () => {
    expect(await readBody(req('{"a":1,"b":["x"]}', { 'content-type': 'application/json' }), LIMIT)).toEqual({
      a: 1,
      b: ['x'],
    });
  });

  it('accepts a charset parameter', async () => {
    expect(
      await readBody(req('{"a":1}', { 'content-type': 'application/json; charset=utf-8' }), LIMIT),
    ).toEqual({
      a: 1,
    });
  });

  it('no body -> undefined (POST with nothing, e.g. /api/auth/refresh)', async () => {
    expect(await readBody(req(null), LIMIT)).toBeUndefined();
  });

  it('GET body is ignored', async () => {
    expect(await readBody(new Request('http://a.ezitrd.test/api/x'), LIMIT)).toBeUndefined();
  });

  it('bad JSON -> 400 BAD_REQUEST', async () => {
    const e = await errorOf(readBody(req('{"a":', { 'content-type': 'application/json' }), LIMIT));
    expect([e.status, e.code]).toEqual([400, 'BAD_REQUEST']);
  });

  it('empty JSON body -> 400, like Fastify', async () => {
    const e = await errorOf(readBody(req('', { 'content-type': 'application/json' }), LIMIT));
    expect(e.status).toBe(400);
  });

  it('__proto__ / constructor.prototype in JSON -> 400 (prototype poisoning)', async () => {
    for (const s of ['{"__proto__":{"x":1}}', '{"a":{"constructor":{"prototype":{"x":1}}}}']) {
      const e = await errorOf(readBody(req(s, { 'content-type': 'application/json' }), LIMIT));
      expect(e.status).toBe(400);
    }
  });

  it('over the limit by Content-Length -> 413 without reading', async () => {
    const e = await errorOf(
      readBody(req('{}', { 'content-type': 'application/json', 'content-length': String(LIMIT + 1) }), LIMIT),
    );
    expect(e.status).toBe(413);
  });

  it('over the limit while streaming (no or false Content-Length) -> 413', async () => {
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(LIMIT / 2));
        c.close();
      },
    });
    const e = await errorOf(readBody(req(big, { 'content-type': 'application/json' }), LIMIT));
    expect(e.status).toBe(413);
  });

  it('text/plain is passed through as a string (Fastify default), zod then refuses it', async () => {
    expect(await readBody(req('hello', { 'content-type': 'text/plain' }), LIMIT)).toBe('hello');
  });

  it('unknown content type with a body -> 415', async () => {
    const e = await errorOf(readBody(req('x', { 'content-type': 'application/xml' }), LIMIT));
    expect(e.status).toBe(415);
  });
});

describe('parseQuery', () => {
  it('turns the query string into an object; repeated keys become arrays', () => {
    expect(parseQuery('?a=1&b=x%20y&a=2&c=')).toEqual({ a: ['1', '2'], b: 'x y', c: '' });
  });

  it('empty -> {} with no prototype keys', () => {
    expect(parseQuery('')).toEqual({});
    const q = parseQuery('?__proto__=x');
    expect(Object.getPrototypeOf(q)).toBe(null);
  });
});

describe('readUpload', () => {
  const MAX = 1000;
  const boundary = '----ezitrdtest';
  function multipart(name: string, content: Buffer, type = 'image/png'): Request {
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="logo.png"\r\nContent-Type: ${type}\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return req(body, { 'content-type': `multipart/form-data; boundary=${boundary}` });
  }

  it('returns the file bytes and its declared type', async () => {
    const f = await readUpload(multipart('file', Buffer.from('PNGDATA')), MAX);
    expect(f.buffer.toString()).toBe('PNGDATA');
    expect(f.mimetype).toBe('image/png');
  });

  it('not multipart -> 400', async () => {
    const e = await errorOf(readUpload(req('{}', { 'content-type': 'application/json' }), MAX));
    expect(e.status).toBe(400);
  });

  it('no field named "file" -> 400', async () => {
    const e = await errorOf(readUpload(multipart('other', Buffer.from('x')), MAX));
    expect(e.status).toBe(400);
  });

  it('file larger than the limit -> 413 FILE_TOO_LARGE', async () => {
    const e = await errorOf(readUpload(multipart('file', Buffer.alloc(MAX + 1)), MAX));
    expect([e.status, e.code]).toEqual([413, 'FILE_TOO_LARGE']);
  });

  it('a huge Content-Length is refused before reading -> 413 FILE_TOO_LARGE', async () => {
    const r = new Request('http://a.ezitrd.test/api/x', {
      method: 'POST',
      body: 'x',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': '50000000' },
    });
    const e = await errorOf(readUpload(r, MAX));
    expect([e.status, e.code]).toEqual([413, 'FILE_TOO_LARGE']);
  });
});
