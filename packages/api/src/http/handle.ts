// The API's one entry point: a standard Web Request in, a Response out (D-127, replaces the Fastify app).
// No framework and no listener: Next.js calls it from app/api/[...path]/route.ts, tests call it directly.
// For each request, in order:
//   /health                                   -> { ok: true }
//   signup paths (/api/signup, /api/signup/confirm) -> platform/apex.ts (D-147)
//   route match (method + path)               -> no match: the same 404
//   per-IP rate limit for the route           -> 429 with Retry-After
//   body: JSON up to 256 KB                   -> bad JSON 400, too large 413, other content type 415
//   runRoute() in route.ts: tenant from the token (D-152; public routes find theirs from a secret), read-only
//   check, ONE withTenant transaction, permission, zod, handler
//   errors -> HttpError status / StockError mapping / 500; security headers + no-store on every answer
import { sql } from '@ezitrd/db';
import { StockError, type StockErrorCode } from '@ezitrd/stock-engine';
import type { Logger } from 'pino';
import { readBody, parseQuery, readUpload } from './body';
import { clientIp } from './client';
import { parseCookies } from './cookies';
import { HttpError } from './errors';
import { applySecurityHeaders } from './headers';
import { parseWindow, RateLimiter } from './rate-limit';
import { BadPath, createRouter } from './router';
import { ReplyState, runRoute, type Deps, type RouteDef } from './route';
import type { AdminHandler } from '../platform/admin/handler';
import { APEX_PATHS, type ApexHandler } from '../platform/apex';
import { ALL_ROUTES } from '../routes/index';

export type Handler = (request: Request) => Promise<Response>;

const BODY_LIMIT = 256 * 1024;
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'Not found' } };
const RATE_LIMITED_BODY = {
  error: { code: 'RATE_LIMITED', message: 'Too many attempts. Wait a moment and try again.' },
};

/** packages/stock-engine errors -> HTTP (CLAUDE.md "Stock"; docs/04). NOT_FOUND looks exactly like any other 404. */
const STOCK_STATUS: Record<StockErrorCode, number> = {
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  INSUFFICIENT_STOCK: 409,
  DATE_NOT_ALLOWED: 422,
  VALIDATION: 400,
  CREDIT_LIMIT: 409, // details.mode warn|block; the client confirms (or overrides) and retries
};

function json(status: number, body: unknown, headers = new Headers()): Response {
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers: applySecurityHeaders(headers) });
}

/** Status, headers and cookies the route set, plus the body it returned. */
function toResponse(reply: ReplyState, body: unknown): Response {
  const headers = new Headers(reply.headers);
  for (const c of reply.cookies) headers.append('set-cookie', c);
  // Nothing returned (undefined or null) -> 204, as Fastify did.
  if (body === undefined || body === null)
    return new Response(null, { status: 204, headers: applySecurityHeaders(headers) });
  if (body instanceof Uint8Array) {
    // Binary (the public logo): the route set its own content-type.
    if (!headers.has('content-type')) headers.set('content-type', 'application/octet-stream');
    return new Response(new Uint8Array(body), {
      status: reply.status,
      headers: applySecurityHeaders(headers),
    });
  }
  return json(reply.status, body, headers);
}

/** An error thrown anywhere in the request -> the answer the client gets. Cookies the route set stay. */
function errorResponse(err: unknown, reply: ReplyState, log: Logger | null): Response {
  const headers = new Headers(reply.headers);
  for (const c of reply.cookies) headers.append('set-cookie', c);
  if (err instanceof HttpError) {
    return json(
      err.status,
      { error: { code: err.code, message: err.message, details: err.details } },
      headers,
    );
  }
  if (err instanceof StockError) {
    if (err.code === 'NOT_FOUND') return json(404, NOT_FOUND_BODY, headers);
    return json(
      STOCK_STATUS[err.code],
      { error: { code: err.code, message: err.message, details: err.details } },
      headers,
    );
  }
  log?.error({ err }, 'unhandled error');
  return json(500, { error: { code: 'INTERNAL', message: 'Something went wrong' } }, headers);
}

export interface HandlerOptions {
  /** pino logger; null = silent (tests). Never logs headers, cookies or bodies (docs/05 §7). */
  logger?: Logger | null;
  routes?: RouteDef[];
  /** Self-signup (D-147), for the paths in APEX_PATHS. None = 404 there. */
  apex?: ApexHandler;
  /** The platform admin console (D-153), for every path under /api/admin/. None = 404 there. */
  admin?: AdminHandler;
}

export function createHandler(deps: Deps, opts: HandlerOptions = {}): Handler {
  const router = createRouter(opts.routes ?? ALL_ROUTES);
  const limiter = new RateLimiter();
  // Parse every window once, so a typo fails at startup rather than on the first request.
  const windows = new Map<RouteDef, number>();
  for (const def of opts.routes ?? ALL_ROUTES)
    if (def.rateLimit) windows.set(def, parseWindow(def.rateLimit.timeWindow));
  const baseLog = opts.logger ?? null;

  return async function handle(request: Request): Promise<Response> {
    const started = performance.now();
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/health') return json(200, { ok: true });
    if (path === '/health/db') {
      // B5 uptime check: the database answers too. SELECT 1 only: no table, no tenant data.
      try {
        await sql`SELECT 1`.execute(deps.db);
        return json(200, { ok: true, db: true });
      } catch (err) {
        baseLog?.error({ err }, 'health check: database not reachable');
        return json(503, { ok: false, db: false });
      }
    }

    let log = baseLog;
    const reply = new ReplyState();
    let res: Response;
    try {
      res = await (async () => {
        if (APEX_PATHS.has(path)) {
          if (!opts.apex) return json(404, NOT_FOUND_BODY);
          return opts.apex(request, clientIp(request.headers, deps.config.trustedProxyHops));
        }

        // D-153: the console has its own accounts, tokens, cookie and audit log; the business routes never see it.
        if (path === '/api/admin' || path.startsWith('/api/admin/')) {
          if (!opts.admin) return json(404, NOT_FOUND_BODY);
          return opts.admin(request, clientIp(request.headers, deps.config.trustedProxyHops));
        }

        let match;
        try {
          match = router.match(request.method, path);
        } catch (e) {
          if (e instanceof BadPath)
            return json(400, { error: { code: 'BAD_REQUEST', message: 'Bad request' } });
          throw e;
        }
        if (!match) return json(404, NOT_FOUND_BODY);
        const def = match.def;

        const ip = clientIp(request.headers, deps.config.trustedProxyHops);
        if (def.rateLimit) {
          const hit = limiter.hit(
            `${def.method} ${def.url} ${ip ?? 'unknown'}`,
            def.rateLimit.max,
            windows.get(def)!,
          );
          if (!hit.ok)
            return json(429, RATE_LIMITED_BODY, new Headers({ 'retry-after': String(hit.retryAfterSec) }));
        }

        const body = def.upload ? undefined : await readBody(request, BODY_LIMIT);
        const out = await runRoute(
          def,
          {
            request,
            pathAndQuery: path + url.search,
            headers: request.headers,
            cookies: parseCookies(request.headers.get('cookie')),
            params: match.params,
            query: parseQuery(url.search),
            body,
            ip,
          },
          deps,
          reply,
          {
            readUpload,
            onAfterCommitError: (err) => log?.error({ err }, 'after-commit task failed'),
            // docs/05 §7: tenant_id on every log line, including "request completed".
            onTenant: (tenantId) => void (log = baseLog?.child({ tenant_id: tenantId }) ?? null),
          },
        );
        return toResponse(reply, out);
      })();
    } catch (err) {
      res = errorResponse(err, reply, log);
    }
    log?.info(
      {
        method: request.method,
        path, // no query string: it can hold search terms
        statusCode: res.status,
        responseTime: Math.round(performance.now() - started),
      },
      'request completed',
    );
    return res;
  };
}
