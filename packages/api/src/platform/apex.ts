// The API on the landing site host (ezitrd.com / www, no tenant): self-signup, its confirmation, and "find my
// workspace" (D-147). Everything else on the apex answers 404, exactly like an unknown tenant. Uses its own tiny
// PLATFORM pool (docs/05 §1), opened on the first request. Emails go out only after the transaction commits.
import type { Logger } from 'pino';
import { findWorkspaceSchema, signupConfirmSchema, signupSchema } from '@ezitrd/shared';
import type { PlatformDb } from '@ezitrd/db';
import type { Config } from '../config';
import type { Mailer } from '../services/mail';
import { readBody } from '../http/body';
import { applySecurityHeaders } from '../http/headers';
import { RateLimiter } from '../http/rate-limit';
import { HttpError } from '../http/errors';
import { openPlatformDb } from './tenants';
import { confirmSignup, findWorkspaces, requestSignup, SignupError, type Outbox } from './signup';

export type ApexHandler = (request: Request, ip: string | null) => Promise<Response>;

export interface ApexDeps {
  config: Config;
  mailer: Mailer;
  logger?: Logger | null;
  /** Tests pass their own; the live server opens a 2-connection pool on first use. */
  platform?: PlatformDb;
}

/** Per-IP limits on the apex routes. */
const LIMITS: Record<string, { max: number; windowMs: number }> = {
  'POST /api/signup': { max: 10, windowMs: 3_600_000 },
  'POST /api/signup/confirm': { max: 30, windowMs: 3_600_000 },
  'POST /api/auth/find-workspace': { max: 5, windowMs: 900_000 },
};

function json(status: number, body: unknown, headers = new Headers()): Response {
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers: applySecurityHeaders(headers) });
}
const err = (status: number, code: string, message: string, field?: string) =>
  json(status, { error: { code, message, ...(field ? { field } : {}) } });

export function createApexHandler(deps: ApexDeps): ApexHandler {
  const limiter = new RateLimiter();
  let platform = deps.platform ?? null;
  const db = () => (platform ??= openPlatformDb(deps.config, 2));
  const log = deps.logger ?? null;

  /** Sends after the transaction committed. Returns false if any email failed (logged, never thrown). */
  async function send(outbox: Outbox): Promise<boolean> {
    let ok = true;
    for (const m of outbox.mails) {
      try {
        await deps.mailer.send(m);
      } catch (e) {
        ok = false;
        log?.error({ err: e }, 'after-commit task failed');
      }
    }
    return ok;
  }

  return async function apex(request, ip) {
    const path = new URL(request.url).pathname;
    const key = `${request.method} ${path}`;
    const limit = LIMITS[key];
    if (!limit) return err(404, 'NOT_FOUND', 'Not found');
    const hit = limiter.hit(`${key} ${ip ?? 'unknown'}`, limit.max, limit.windowMs);
    if (!hit.ok) {
      const h = new Headers({ 'retry-after': String(hit.retryAfterSec) });
      return json(
        429,
        { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Wait a moment and try again.' } },
        h,
      );
    }

    let body: unknown;
    try {
      body = await readBody(request, 16 * 1024);
    } catch (e) {
      if (e instanceof HttpError) return err(e.status, e.code, e.message);
      throw e;
    }
    const outbox: Outbox = { mails: [] };
    try {
      if (key === 'POST /api/signup') {
        const p = signupSchema.safeParse(body);
        if (!p.success) {
          const issue = p.error.issues[0]!;
          const field =
            issue.path[0] === 'workspace' || issue.path[0] === 'email' ? String(issue.path[0]) : undefined;
          return err(422, 'VALIDATION', issue.message, field);
        }
        await requestSignup(db(), deps.config, p.data, ip, outbox);
        // The confirmation email IS the next step: if it did not go out, say so instead of "check your email".
        // The request stays stored; the same person sending the form again replaces it with a new link.
        if (!(await send(outbox)))
          return err(
            503,
            'EMAIL_NOT_SENT',
            'We could not send the confirmation email just now. Try again in a few minutes.',
          );
        return json(202, { ok: true });
      }
      if (key === 'POST /api/signup/confirm') {
        const p = signupConfirmSchema.safeParse(body);
        if (!p.success)
          return err(410, 'LINK_INVALID', 'This link is not valid. Check that you copied the whole link.');
        const r = await confirmSignup(db(), deps.config, p.data.token, outbox);
        await send(outbox);
        return json(200, r);
      }
      // find-workspace: the same answer whatever happens below (anti-enumeration), so a bad email is also 200.
      const p = findWorkspaceSchema.safeParse(body);
      if (p.success) await findWorkspaces(db(), deps.config, p.data.email, outbox);
      await send(outbox);
      return json(200, { ok: true });
    } catch (e) {
      if (e instanceof SignupError)
        return err(e.status, e.status === 429 ? 'RATE_LIMITED' : 'SIGNUP', e.message, e.field);
      log?.error({ err: e }, 'unhandled error (apex)');
      return err(500, 'INTERNAL', 'Something went wrong');
    }
  };
}
