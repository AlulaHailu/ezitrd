// Reading request bodies, query strings and the logo upload from a standard Web Request
// (replaces Fastify's body parsers and @fastify/multipart, D-127). Same answers as Fastify gave:
//   bad or empty JSON, prototype poisoning -> 400; over the limit -> 413; unknown content type -> 415;
//   logo over its limit -> 413 FILE_TOO_LARGE.
import { badRequest, HttpError } from './errors';

export interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
}

const tooLarge = () => new HttpError(413, 'BAD_REQUEST', 'Bad request');
const fileTooLarge = (maxBytes: number) =>
  new HttpError(413, 'FILE_TOO_LARGE', `File is larger than ${Math.round(maxBytes / 1024)} KB`);

/** Reads the raw body, never more than `limit` bytes; `onTooLarge` builds the error. */
async function readCapped(req: Request, limit: number, onTooLarge: () => HttpError): Promise<Buffer> {
  const declared = req.headers.get('content-length');
  if (declared !== null && Number(declared) > limit) throw onTooLarge();
  if (!req.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw onTooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const mediaType = (req: Request) =>
  (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();

/** JSON.parse that refuses `__proto__` and `constructor.prototype` keys (as Fastify's secure-json-parse). */
function safeJsonParse(text: string): unknown {
  return JSON.parse(text, function (key, value) {
    if (key === '__proto__') throw new SyntaxError('forbidden key');
    if (key === 'constructor' && value !== null && typeof value === 'object' && 'prototype' in value)
      throw new SyntaxError('forbidden key');
    return value;
  });
}

/** The parsed body: JSON value, string for text/plain, undefined when there is none (or GET/HEAD). */
export async function readBody(req: Request, limit: number): Promise<unknown> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const type = mediaType(req);
  const raw = await readCapped(req, limit, tooLarge);
  if (type === 'application/json') {
    try {
      return safeJsonParse(raw.toString('utf8'));
    } catch {
      throw badRequest('Bad request');
    }
  }
  if (raw.length === 0) return undefined;
  if (type === 'text/plain') return raw.toString('utf8');
  throw new HttpError(415, 'BAD_REQUEST', 'Bad request');
}

/** '?a=1&a=2&b=x' -> { a: ['1','2'], b: 'x' } (Node querystring rules, as Fastify). No prototype keys. */
export function parseQuery(search: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = Object.create(null);
  for (const [k, v] of new URLSearchParams(search)) {
    const prev = out[k];
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return out;
}

/** Room for the multipart boundaries and part headers around the file itself. */
const MULTIPART_OVERHEAD = 16 * 1024;

/** One multipart/form-data file in the field "file", at most maxBytes. */
export async function readUpload(req: Request, maxBytes: number): Promise<UploadedFile> {
  const contentType = req.headers.get('content-type') ?? '';
  if (mediaType(req) !== 'multipart/form-data') throw badRequest('Expected a multipart/form-data upload');
  const raw = await readCapped(req, maxBytes + MULTIPART_OVERHEAD, () => fileTooLarge(maxBytes));
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(raw), { headers: { 'content-type': contentType } }).formData();
  } catch {
    throw badRequest('Malformed multipart upload');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string') throw badRequest('Missing file field "file"');
  if (file.size > maxBytes) throw fileTooLarge(maxBytes);
  return { buffer: Buffer.from(await file.arrayBuffer()), mimetype: file.type };
}
