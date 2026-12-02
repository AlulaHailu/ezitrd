// Self-signup and its confirmation (D-147): no tenant exists yet. handle.ts sends the paths in APEX_PATHS here
// (D-152: one address for every business, so they are picked by path, not by host). Uses its own tiny
// PLATFORM pool (docs/05 §1), opened on the first request. Emails go out only after the transaction commits.
import type { Logger } from 'pino';
import { signupConfirmSchema, signupSchema } from '@ezitrd/shared';
import type { PlatformDb } from '@ezitrd/db';
import type { Config } from '../config';
import type { Mailer } from '../services/mail';
import { readBody } from '../http/body';
import { applySecurityHeaders } from '../http/headers';
import { RateLimiter } from '../http/rate-limit';
import { HttpError } from '../http/errors';
import { openPlatformDb } from './tenants';
import { confirmSignup, requestSignup, SignupError, type Outbox } from './signup';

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
};

/** The paths this handler answers (any method; a wrong method is a 404 here too). */
export const APEX_PATHS: ReadonlySet<string> = new Set(['/api/signup', '/api/signup/confirm']);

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
          const field = issue.path[0] === 'email' ? 'email' : undefined;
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
      // POST /api/signup/confirm (the only other key in LIMITS)
      const p = signupConfirmSchema.safeParse(body);
      if (!p.success)
        return err(410, 'LINK_INVALID', 'This link is not valid. Check that you copied the whole link.');
      const r = await confirmSignup(db(), deps.config, p.data.token, outbox);
      await send(outbox);
      return json(200, r);
    } catch (e) {
      if (e instanceof SignupError)
        return err(e.status, e.status === 429 ? 'RATE_LIMITED' : 'SIGNUP', e.message, e.field);
      log?.error({ err: e }, 'unhandled error (apex)');
      return err(500, 'INTERNAL', 'Something went wrong');
    }
  };
}
