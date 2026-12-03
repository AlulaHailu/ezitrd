// The route table and the one wrapper every route goes through. D-152: one address for every business, so the
// tenant never comes from the host. In order, for each request:
//   1. (signed-in routes) verify the access token; its tenant (tid) must exist and not be closed -> else 401.
//      Public routes find their tenant themselves from a secret (refresh cookie, one-time token, email +
//      password) and enter it with ctx.inTenant() (PublicCtx); steps 2-6 then apply inside it.
//   2. tenant status: read_only blocks writes             -> 403 TENANT_READ_ONLY
//   4. ONE transaction: withTenant(tenant.id) -> load user + permissions (active? token_version?) -> 401
//      -> session live and not idle (D-83; an idle session is revoked, committed, then 401 SESSION_IDLE)
//      -> record activity -> permission check -> 403 -> validate params / query / body with zod -> 400 -> handler
//   5. Idempotency-Key (D-95, signed-in POST only): a stored response for (user, key) is replayed; a new one is
//      stored in the SAME transaction as the change, so a failed request leaves no key behind
//   6. after COMMIT: side effects queued with ctx.afterCommit (emails)
// Routes with `stock: true` call packages/stock-engine: the whole transaction (steps 4-5) is retried on a
// serialization failure or deadlock (withStockRetry, D-99).
// Routes are plain data (RouteDef), so tests can be generated from the same table (docs/05 §8 items 3 and 11).
import { createHash } from 'node:crypto';
import { sql, withTenant, type AppDb, type TenantTx } from '@ezitrd/db';
import { withStockRetry } from '@ezitrd/stock-engine';
import { PERMISSION_KEYS, type PermissionKey } from '@ezitrd/shared';
import { z, type ZodType } from 'zod';
import type { Config } from '../config';
import { verifyAccessToken, type Passwords } from '../auth/crypto';
import { checkAndTouchSession } from '../auth/session';
import { verifySupportToken, type SupportClaims } from '../auth/support-token';
import { writeAudit, type AuditEntry } from '../services/audit';
import type { Mailer } from '../services/mail';
import type { UploadedFile } from './body';
import { clearCookieHeader, setCookieHeader, type CookieOptions } from './cookies';
import { badRequest, forbidden, HttpError, notFound, sessionIdle, unauthorized } from './errors';
import { resolveTenantById, type ResolvedTenant } from './tenant';

export type { UploadedFile } from './body';

export interface Deps {
  config: Config;
  db: AppDb;
  mailer: Mailer;
  passwords: Passwords;
  /** D-153 step 7: called for every page a support token opens, so it is also in the console's audit log (platform
   *  pool, set by runtime.ts). Awaited: if the console log cannot be written, the page is not shown. */
  onSupportView?: (e: SupportViewEvent) => Promise<void>;
}

export interface SupportViewEvent {
  staffId: string;
  staffName: string;
  tenantId: string;
  grantId: string;
  path: string;
  ip: string | null;
}

/** A support view (D-153 step 7): EziTrd staff reading this business with its Admin's consent, read-only. */
export interface SupportSession {
  staffId: string;
  staffName: string;
  grantId: string;
  until: Date;
}

export interface CurrentUser {
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  roleCode: string;
  roleName: string;
  tokenVersion: number;
  permissions: ReadonlySet<PermissionKey>;
}

export interface Ctx<P = unknown, Q = unknown, B = unknown> {
  deps: Deps;
  tenant: ResolvedTenant;
  trx: TenantTx;
  user: CurrentUser | null;
  params: P;
  query: Q;
  body: B;
  file: UploadedFile | null;
  /** Client IP (D-129); null when no trusted proxy tells us. */
  ip: string | null;
  /** The request's headers (read only). */
  headers: Headers;
  /** A request cookie, or undefined. */
  cookie(name: string): string | undefined;
  /** Response status (default 200; a handler returning nothing answers 204). */
  status(code: number): void;
  /** Sets a response header. */
  header(name: string, value: string): void;
  setCookie(name: string, value: string, opts: CookieOptions): void;
  /** Expires the cookie: same name, path and flags as when it was set. */
  clearCookie(name: string, opts: CookieOptions): void;
  audit(e: AuditEntry): Promise<void>;
  afterCommit(fn: () => Promise<void>): void;
  /** Set only on a support view (read-only, GET only); `user` is then a stand-in with no row in app_user. */
  support?: SupportSession;
}

/** Tenant tables whose ids appear as :id in a URL (for the generated cross-tenant tests). */
export type IdTable =
  | 'app_user'
  | 'role'
  | 'store'
  | 'unit_of_measure'
  | 'category'
  | 'attribute_definition'
  | 'item'
  | 'tax_rate'
  | 'vendor'
  | 'customer'
  | 'customer_group'
  | 'purchase_order'
  | 'purchase'
  | 'transfer'
  | 'stock_adjustment'
  | 'purchase_return'
  | 'sale'
  | 'sales_return'
  | 'payment'
  | 'notification';

/** A public route (no signed-in user) before it knows its tenant (D-152). It finds the tenant from something the
 *  client cannot forge (the refresh cookie's row, a one-time token's row, email + password) and runs its work inside
 *  that tenant with inTenant(): the same withTenant transaction, read-only check, audit and after-commit emails as
 *  every other route. It may enter several tenants one after the other (sign-in, forgot password). */
export interface PublicCtx<P = unknown, Q = unknown, B = unknown> {
  deps: Deps;
  params: P;
  query: Q;
  body: B;
  ip: string | null;
  headers: Headers;
  cookie(name: string): string | undefined;
  status(code: number): void;
  header(name: string, value: string): void;
  setCookie(name: string, value: string, opts: CookieOptions): void;
  clearCookie(name: string, opts: CookieOptions): void;
  /** One transaction inside this tenant. Unknown or closed tenant -> 404. Its emails go out after its COMMIT. */
  inTenant<T>(tenantId: string, fn: (ctx: Ctx<P, Q, B>) => Promise<T>): Promise<T>;
}

interface RouteBase<P, Q, B> {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  params?: ZodType<P>;
  query?: ZodType<Q>;
  body?: ZodType<B>;
  /** Non-GET routes are blocked for read_only tenants unless this is true (login, export, billing). */
  allowWhenReadOnly?: boolean;
  /** Accept one multipart file field named "file" up to maxBytes. */
  upload?: { maxBytes: number };
  rateLimit?: { max: number; timeWindow: string };
  /** Always record activity (the heartbeat route). Other signed-in routes record it at most once a minute. */
  heartbeat?: boolean;
  /** Calls packages/stock-engine: retry the whole transaction on serialization failure / deadlock. */
  stock?: boolean;
  /** For generated cross-tenant tests: the :id param refers to a row of this tenant table. */
  idOf?: IdTable;
  /** A GET a support view may not use (the whole-business export): 404 for a support token. */
  noSupport?: boolean;
}

/** 'signed-in' = any active user of the tenant; otherwise the named permission is required. */
export interface UserRouteDef<P, Q, B> extends RouteBase<P, Q, B> {
  auth: 'user';
  permission: PermissionKey | 'signed-in';
  /** Return the response body (an object for JSON, a Buffer for binary, nothing for 204). Set status and
   *  headers with ctx.status() / ctx.header(); the wrapper sends after COMMIT, so a client is never told
   *  "done" for a change that then rolls back. */
  handler(ctx: Ctx<P, Q, B>): Promise<unknown>;
}

export interface PublicRouteDef<P, Q, B> extends RouteBase<P, Q, B> {
  auth: 'public';
  /** No tenant yet: the handler enters one with ctx.inTenant() (D-152). */
  handler(ctx: PublicCtx<P, Q, B>): Promise<unknown>;
}

// `any` defaults let one RouteDef[] hold routes with different param/body types; each route is still
// fully typed where it is written, via route<P, Q, B>() / publicRoute<P, Q, B>().
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RouteDef<P = any, Q = any, B = any> = UserRouteDef<P, Q, B> | PublicRouteDef<P, Q, B>;

/** Typed helper so each signed-in route's handler sees its own params/query/body types. */
export function route<P = unknown, Q = unknown, B = unknown>(def: UserRouteDef<P, Q, B>): UserRouteDef<P, Q, B> {
  return def;
}

/** Typed helper for public routes (sign-in, refresh, links from emails, the sign-in page's settings). */
export function publicRoute<P = unknown, Q = unknown, B = unknown>(
  def: PublicRouteDef<P, Q, B>,
): PublicRouteDef<P, Q, B> {
  return def;
}

function parse<T>(schema: ZodType<T> | undefined, value: unknown, where: string): T {
  if (!schema) return undefined as T;
  const r = schema.safeParse(value);
  if (!r.success) throw badRequest(`Invalid ${where}`, z.flattenError(r.error));
  return r.data;
}

async function loadUser(
  trx: TenantTx,
  tenantId: string,
  userId: string,
): Promise<(CurrentUser & { isActive: boolean }) | null> {
  const row = await trx
    .selectFrom('app_user as u')
    .innerJoin('role as r', (j) => j.onRef('r.id', '=', 'u.role_id').onRef('r.tenant_id', '=', 'u.tenant_id'))
    .select([
      'u.id',
      'u.email',
      'u.full_name',
      'u.is_active',
      'u.token_version',
      'r.id as role_id',
      'r.code',
      'r.name',
    ])
    .where('u.tenant_id', '=', tenantId) // defence in depth: RLS already limits to this tenant
    .where('u.id', '=', userId)
    .executeTakeFirst();
  if (!row) return null;
  const perms = await trx
    .selectFrom('role_permission')
    .select('permission_key')
    .where('tenant_id', '=', tenantId)
    .where('role_id', '=', row.role_id)
    .execute();
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    roleId: row.role_id,
    roleCode: row.code,
    roleName: row.name,
    tokenVersion: row.token_version,
    isActive: row.is_active,
    permissions: new Set(perms.map((p) => p.permission_key as PermissionKey)),
  };
}

/** Returned from the transaction instead of throwing, so the idle session's revocation is committed. */
const IDLE = Symbol('session-idle');

// ---------------------------------------------------------------------------
// Idempotency (D-95)
// ---------------------------------------------------------------------------
interface Replay {
  replay: true;
  status: number;
  body: unknown;
}
const isReplay = (v: unknown): v is Replay =>
  typeof v === 'object' && v !== null && (v as { replay?: unknown }).replay === true;

interface IdemRequest {
  key: string;
  hash: string;
  method: string;
  path: string;
}

function idempotencyOf(req: RouteRequest, def: RouteDef): IdemRequest | null {
  if (def.method !== 'POST' || def.auth !== 'user') return null;
  const key = req.headers.get('idempotency-key');
  if (key === null) return null;
  if (key.length < 8 || key.length > 200) throw badRequest('Idempotency-Key must be 8 to 200 characters');
  const path = req.pathAndQuery;
  const hash = createHash('sha256')
    .update(
      `${def.method} ${path}
${JSON.stringify(req.body ?? null)}`,
    )
    .digest('hex');
  return { key, hash, method: def.method, path };
}

/** The stored response for this key, or null. Same key with another request -> 422. */
async function findReplay(
  trx: TenantTx,
  tenantId: string,
  userId: string,
  idem: IdemRequest,
): Promise<Replay | null> {
  const row = await trx
    .selectFrom('idempotency_key')
    .select(['request_hash', 'status_code', 'response_body'])
    .where('tenant_id', '=', tenantId)
    .where('user_id', '=', userId)
    .where('key', '=', idem.key)
    .executeTakeFirst();
  if (!row) return null;
  if (row.request_hash !== idem.hash)
    throw new HttpError(
      422,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request.',
    );
  return { replay: true, status: row.status_code, body: row.response_body };
}

function bearer(headers: Headers): string | null {
  const h = headers.get('authorization');
  return h && h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

// ---------------------------------------------------------------------------
// Running one route
// ---------------------------------------------------------------------------

/** What handle.ts has already worked out about the request before the route runs. */
export interface RouteRequest {
  /** The original request (the upload is read from it). */
  request: Request;
  /** Path plus query string, as the client sent it (idempotency keys are bound to it). */
  pathAndQuery: string;
  headers: Headers;
  cookies: Record<string, string>;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  /** Parsed body (undefined for upload routes: the upload is read from `request` after the checks). */
  body: unknown;
  ip: string | null;
}

/** Response status, headers and cookies, collected while the route runs. Kept on errors too, so a cookie
 *  cleared just before a 401 is still cleared. */
export class ReplyState {
  status = 200;
  readonly headers = new Headers();
  readonly cookies: string[] = [];
}

export interface RunOptions {
  readUpload(req: Request, maxBytes: number): Promise<UploadedFile>;
  /** Called when an after-commit task (an email) fails; the client already has its answer. */
  onAfterCommitError(err: unknown): void;
  /** Called with the tenant's id once the request knows it (log lines carry tenant_id, docs/05 §7). */
  onTenant?(tenantId: string): void;
}

function readOnlyCheck(def: RouteDef, tenant: ResolvedTenant): void {
  if (tenant.status === 'read_only' && def.method !== 'GET' && !def.allowWhenReadOnly) {
    throw new HttpError(
      403,
      'TENANT_READ_ONLY',
      'This workspace is read-only. Renew the subscription to make changes.',
    );
  }
}

/** Request/response helpers shared by Ctx and PublicCtx. */
function replyHelpers(req: RouteRequest, reply: ReplyState) {
  return {
    ip: req.ip,
    headers: req.headers,
    cookie: (name: string) => req.cookies[name],
    status: (code: number) => void (reply.status = code),
    header: (name: string, value: string) => void reply.headers.set(name, value),
    setCookie: (name: string, value: string, o: CookieOptions) =>
      void reply.cookies.push(setCookieHeader(name, value, o)),
    clearCookie: (name: string, o: CookieOptions) => void reply.cookies.push(clearCookieHeader(name, o)),
  };
}

/** A public route: validate the input, then the handler enters its tenant(s) with inTenant(). */
async function runPublicRoute(
  def: PublicRouteDef<unknown, unknown, unknown>,
  req: RouteRequest,
  deps: Deps,
  reply: ReplyState,
  opts: RunOptions,
): Promise<unknown> {
  const params = parse(def.params, req.params, 'path parameters');
  const query = parse(def.query, req.query, 'query');
  const body = parse(def.body, req.body, 'request body');
  const helpers = replyHelpers(req, reply);
  const pctx: PublicCtx = {
    deps,
    params,
    query,
    body,
    ...helpers,
    async inTenant<T>(tenantId: string, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
      const tenant = await resolveTenantById(deps.db, tenantId);
      if (!tenant) throw notFound();
      opts.onTenant?.(tenant.id);
      readOnlyCheck(def, tenant);
      const afterCommit: (() => Promise<void>)[] = [];
      const run = () =>
        withTenant(deps.db, tenant.id, async (trx) => {
          afterCommit.length = 0; // a retried attempt starts clean
          const ctx: Ctx = {
            deps,
            tenant,
            trx,
            user: null,
            params,
            query,
            body,
            file: null,
            ...helpers,
            audit: (e) => writeAudit(trx, { tenantId: tenant.id, actorUserId: null, ip: req.ip }, e),
            afterCommit: (f) => void afterCommit.push(f),
          };
          return fn(ctx);
        });
      const out = def.stock ? await withStockRetry(run) : await run();
      for (const f of afterCommit) f().catch(opts.onAfterCommitError);
      return out;
    },
  };
  return def.handler(pctx);
}

/** The stand-in user of a support view: every permission, so each screen shows what the business's Admin would see;
 *  writes never reach a handler (only GET routes run). Its id matches no app_user row. */
const SUPPORT_USER_ID = '00000000-0000-0000-0000-000000000000';
function supportUser(staffName: string): CurrentUser {
  return {
    id: SUPPORT_USER_ID,
    email: '',
    fullName: staffName,
    roleId: SUPPORT_USER_ID,
    roleCode: 'ezitrd_support',
    roleName: 'EziTrd support',
    tokenVersion: 0,
    permissions: new Set(PERMISSION_KEYS),
  };
}

const supportReadOnly = () =>
  new HttpError(403, 'SUPPORT_READ_ONLY', 'This is a read-only support view. Nothing can be changed here.');

/** D-153 step 7: a request with a support token. GET only; the business's grant must be open (else 404, as for a
 *  business that is not there); the page is written to the business's support_access_log and the console's audit
 *  log before the handler runs; RLS applies as for every request (withTenant). */
async function runSupportRoute(
  def: UserRouteDef<unknown, unknown, unknown>,
  claims: SupportClaims,
  req: RouteRequest,
  deps: Deps,
  reply: ReplyState,
  opts: RunOptions,
): Promise<unknown> {
  if (def.method !== 'GET') throw supportReadOnly();
  if (def.noSupport) throw notFound();
  const tenant = await resolveTenantById(deps.db, claims.tenantId);
  if (!tenant) throw notFound();
  opts.onTenant?.(tenant.id);
  const path = req.pathAndQuery.split('?')[0]!;
  return withTenant(deps.db, tenant.id, async (trx) => {
    const grant = await trx
      .selectFrom('support_grant')
      .select(['id', 'until'])
      .where('tenant_id', '=', tenant.id) // defence in depth: RLS already limits to this tenant
      .where('id', '=', claims.grantId)
      .where('ended_at', 'is', null)
      .where('until', '>', sql<Date>`now()`)
      .executeTakeFirst();
    if (!grant) throw notFound();
    await trx
      .insertInto('support_access_log')
      .values({
        tenant_id: tenant.id,
        grant_id: grant.id,
        staff_id: claims.staffId,
        staff_name: claims.staffName,
        path: path.slice(0, 300),
      })
      .execute();
    await deps.onSupportView?.({
      staffId: claims.staffId,
      staffName: claims.staffName,
      tenantId: tenant.id,
      grantId: grant.id,
      path: path.slice(0, 300),
      ip: req.ip,
    });
    const params = parse(def.params, req.params, 'path parameters');
    const query = parse(def.query, req.query, 'query');
    const ctx: Ctx = {
      deps,
      tenant,
      trx,
      user: supportUser(claims.staffName),
      params,
      query,
      body: undefined,
      file: null,
      ...replyHelpers(req, reply),
      audit: async () => {
        throw supportReadOnly(); // a GET never audits; refuse rather than write as nobody
      },
      afterCommit: () => {
        throw supportReadOnly();
      },
      support: { staffId: claims.staffId, staffName: claims.staffName, grantId: grant.id, until: grant.until },
    };
    return def.handler(ctx);
  });
}

/** Runs steps 2-6 above and the handler. Returns the body to send (undefined = 204); status and headers are
 *  in `reply`. Throws HttpError / StockError / anything else for handle.ts to turn into a response. */
export async function runRoute(
  def: RouteDef,
  req: RouteRequest,
  deps: Deps,
  reply: ReplyState,
  opts: RunOptions,
): Promise<unknown> {
  if (def.auth === 'public') return runPublicRoute(def, req, deps, reply, opts);

  // D-152: the tenant is the one the server signed into the access token, never anything else in the request.
  const token = bearer(req.headers);
  const claims = token ? await verifyAccessToken(deps.config, token) : null;
  if (!claims) {
    // Not a business token: maybe a support view's token (D-153 step 7). Off while the console is off.
    const secret = deps.config.platformAdmin?.jwtSecret;
    const support = token && secret ? await verifySupportToken(secret, token) : null;
    if (support) return runSupportRoute(def, support, req, deps, reply, opts);
    throw unauthorized();
  }
  const tenant = await resolveTenantById(deps.db, claims.tid);
  // Closed (or gone) since the token was issued: the session is over.
  if (!tenant) throw unauthorized('Your session has ended. Please sign in again.');
  opts.onTenant?.(tenant.id);
  readOnlyCheck(def, tenant);

  const idem = idempotencyOf(req, def);
  const afterCommit: (() => Promise<void>)[] = [];
  const run = () =>
    withTenant(deps.db, tenant.id, async (trx) => {
      afterCommit.length = 0; // a retried attempt starts clean
      let user: CurrentUser | null = null;
      {
        const u = await loadUser(trx, tenant.id, claims.sub);
        if (!u || !u.isActive || u.tokenVersion !== claims.ver)
          throw unauthorized('Your session has ended. Please sign in again.');
        const s = await checkAndTouchSession(
          trx,
          deps.config,
          { tenantId: tenant.id, userId: u.id, sid: claims.sid, ip: req.ip },
          def.heartbeat === true,
        );
        if (s.status === 'gone') throw unauthorized('Your session has ended. Please sign in again.');
        if (s.status === 'idle') return IDLE;
        // The browser uses this to time its warning and sign-out exactly like the server.
        reply.headers.set('x-session-idle-remaining', String(s.idleRemainingSec));
        if (def.permission !== 'signed-in' && !u.permissions.has(def.permission)) throw forbidden();
        user = u;
      }
      // Validate input only after sign-in and permission checks: callers who may not use this route
      // learn nothing about its input format.
      const params = parse(def.params, req.params, 'path parameters');
      const query = parse(def.query, req.query, 'query');
      const file = def.upload ? await opts.readUpload(req.request, def.upload.maxBytes) : null;
      const body = def.upload ? undefined : parse(def.body, req.body, 'request body');
      const ctx: Ctx = {
        deps,
        tenant,
        trx,
        user,
        params,
        query,
        body,
        file,
        ...replyHelpers(req, reply),
        audit: (e) => writeAudit(trx, { tenantId: tenant.id, actorUserId: user?.id ?? null, ip: req.ip }, e),
        afterCommit: (fn) => void afterCommit.push(fn),
      };
      if (idem && user) {
        const prev = await findReplay(trx, tenant.id, (user as CurrentUser).id, idem);
        if (prev) return prev;
      }
      const out = await def.handler(ctx);
      if (idem && user) {
        await trx
          .insertInto('idempotency_key')
          .values({
            tenant_id: tenant.id,
            user_id: (user as CurrentUser).id,
            key: idem.key,
            method: idem.method,
            path: idem.path,
            request_hash: idem.hash,
            status_code: out === undefined ? 204 : reply.status,
            response_body: out === undefined ? null : JSON.stringify(out),
          })
          .execute();
      }
      return out;
    });

  let result: unknown;
  try {
    result = def.stock ? await withStockRetry(run) : await run();
  } catch (e) {
    // A duplicate that ran at the same time as the first request fails (unique key, or the document is
    // no longer a draft). If the first one stored a response for this key, replay it instead.
    if (!idem) throw e;
    const prev = await withTenant(deps.db, tenant.id, (trx) => findReplay(trx, tenant.id, claims.sub, idem));
    if (!prev) throw e;
    result = prev;
  }

  if (isReplay(result)) {
    reply.headers.set('idempotent-replay', 'true');
    reply.status = result.status;
    return result.status === 204 ? undefined : result.body;
  }
  if (result === IDLE) throw sessionIdle(deps.config.idleTimeoutMin);
  for (const fn of afterCommit) fn().catch(opts.onAfterCommitError);
  return result;
}
