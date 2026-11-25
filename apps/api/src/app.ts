// Builds the Fastify app. Used by server.ts (real listener) and by tests (app.inject()).
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { StockError, type StockErrorCode } from '@ezitrd/stock-engine';
import Fastify, { type FastifyInstance } from 'fastify';
import { HttpError } from './http/errors';
import { registerRoutes, type Deps, type RouteDef } from './http/route';
import { resolveTenant, subdomainFromHost, type ResolvedTenant } from './http/tenant';
import { ALL_ROUTES } from './routes/index';

declare module 'fastify' {
  interface FastifyRequest {
    tenant: ResolvedTenant | null;
  }
}

const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'Not found' } };

/** packages/stock-engine errors -> HTTP (CLAUDE.md "Stock"; docs/04). NOT_FOUND looks exactly like any other 404. */
const STOCK_STATUS: Record<StockErrorCode, number> = {
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  INSUFFICIENT_STOCK: 409,
  DATE_NOT_ALLOWED: 422,
  VALIDATION: 400,
  CREDIT_LIMIT: 409, // details.mode warn|block; the client confirms (or overrides) and retries
};

export async function buildApp(
  deps: Deps,
  opts: { logger?: boolean; routes?: RouteDef[] } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    // X-Forwarded-* is honoured ONLY from these peers (the reverse proxy / Next.js dev server).
    trustProxy: deps.config.trustedProxies,
    bodyLimit: 256 * 1024,
    logger: opts.logger
      ? {
          // Never log credentials or tokens (docs/05 §7). Fastify does not log request bodies.
          redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        }
      : false,
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(multipart);

  app.decorateRequest('tenant', null);

  app.get('/health', async () => ({ ok: true }));

  // Resolve the tenant for every request from the Host header. Unknown or closed => 404, identical either way.
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/health') return;
    const sub = subdomainFromHost(req.hostname, deps.config.baseDomain);
    const tenant = sub ? await resolveTenant(deps.db, sub) : null;
    if (!tenant) return reply.code(404).send(NOT_FOUND_BODY);
    req.tenant = tenant;
    // docs/05 §7: tenant_id (and Fastify's reqId) on every log line, including "request completed".
    req.log = reply.log = req.log.child({ tenant_id: tenant.id });
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-frame-options', 'DENY');
    // API answers are never cached, unless a route sets its own (the public logo).
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send(NOT_FOUND_BODY));

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply
        .code(err.status)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof StockError) {
      if (err.code === 'NOT_FOUND') return reply.code(404).send(NOT_FOUND_BODY);
      return reply
        .code(STOCK_STATUS[err.code])
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429)
      return reply.code(429).send({
        error: { code: 'RATE_LIMITED', message: 'Too many attempts. Wait a moment and try again.' },
      });
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: 'BAD_REQUEST', message: 'Bad request' } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  });

  registerRoutes(app, deps, opts.routes ?? ALL_ROUTES);
  return app;
}
