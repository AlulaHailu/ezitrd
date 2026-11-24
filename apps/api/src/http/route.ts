// The route table and the one wrapper every route goes through. In order, for each request:
//   1. tenant from Host (onRequest hook in app.ts)       -> unknown/closed: 404
//   2. tenant status: read_only blocks writes             -> 403 TENANT_READ_ONLY
//   3. (signed-in routes) verify access token; token's tenant must equal the Host tenant -> else 404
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
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { withTenant, type AppDb, type TenantTx } from '@ezitrd/db';
import { withStockRetry } from '@ezitrd/stock-engine';
import type { PermissionKey } from '@ezitrd/shared';
import { z, type ZodType } from 'zod';
import type { Config } from '../config';
import { verifyAccessToken, type Passwords } from '../auth/crypto';
import { checkAndTouchSession } from '../auth/session';
import { writeAudit, type AuditEntry } from '../services/audit';
import type { Mailer } from '../services/mail';
import type { Storage } from '../services/storage';
import { badRequest, forbidden, HttpError, notFound, sessionIdle, unauthorized } from './errors';
import type { ResolvedTenant } from './tenant';

export interface Deps {
  config: Config;
  db: AppDb;
  mailer: Mailer;
  storage: Storage;
  passwords: Passwords;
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

export interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
}

export interface Ctx<P = unknown, Q = unknown, B = unknown> {
  req: FastifyRequest;
  reply: FastifyReply;
  deps: Deps;
  tenant: ResolvedTenant;
  trx: TenantTx;
  user: CurrentUser | null;
  params: P;
  query: Q;
  body: B;
  file: UploadedFile | null;
  ip: string;
  audit(e: AuditEntry): Promise<void>;
  afterCommit(fn: () => Promise<void>): void;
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
  | 'payment';

/** 'signed-in' = any active user of the tenant; otherwise the named permission is required. */
export type Access = { auth: 'public' } | { auth: 'user'; permission: PermissionKey | 'signed-in' };

// `any` defaults let one RouteDef[] hold routes with different param/body types; each route is still
// fully typed where it is written, via route<P, Q, B>().
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RouteDef<P = any, Q = any, B = any> = Access & {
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
  /** Return the response body. Set status/headers on ctx.reply, but never call reply.send(): the wrapper
   *  sends after COMMIT, so a client is never told "done" for a change that then rolls back. */
  handler(ctx: Ctx<P, Q, B>): Promise<unknown>;
};

/** Typed helper so each route's handler sees its own params/query/body types. */
export function route<P = unknown, Q = unknown, B = unknown>(def: RouteDef<P, Q, B>): RouteDef<P, Q, B> {
  return def;
}

function parse<T>(schema: ZodType<T> | undefined, value: unknown, where: string): T {
  if (!schema) return undefined as T;
  const r = schema.safeParse(value);
  if (!r.success) throw badRequest(`Invalid ${where}`, z.flattenError(r.error));
  return r.data;
}

async function readUpload(req: FastifyRequest, maxBytes: number): Promise<UploadedFile> {
  if (!req.isMultipart()) throw badRequest('Expected a multipart/form-data upload');
  const part = await req.file({ limits: { fileSize: maxBytes, files: 1 } });
  if (!part || part.fieldname !== 'file') throw badRequest('Missing file field "file"');
  const buffer = await part.toBuffer().catch(() => {
    throw new HttpError(413, 'FILE_TOO_LARGE', `File is larger than ${Math.round(maxBytes / 1024)} KB`);
  });
  if (part.file.truncated)
    throw new HttpError(413, 'FILE_TOO_LARGE', `File is larger than ${Math.round(maxBytes / 1024)} KB`);
  return { buffer, mimetype: part.mimetype };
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

function idempotencyOf(req: FastifyRequest, def: RouteDef): IdemRequest | null {
  if (def.method !== 'POST' || def.auth !== 'user') return null;
  const raw = req.headers['idempotency-key'];
  if (raw === undefined) return null;
  const key = Array.isArray(raw) ? raw[0]! : raw;
  if (key.length < 8 || key.length > 200) throw badRequest('Idempotency-Key must be 8 to 200 characters');
  const path = req.url;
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

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

export function registerRoutes(app: FastifyInstance, deps: Deps, routes: RouteDef[]): void {
  for (const def of routes) {
    app.route({
      method: def.method,
      url: def.url,
      config: def.rateLimit ? { rateLimit: def.rateLimit } : {},
      handler: async (req, reply) => {
        const tenant = req.tenant;
        if (!tenant) throw notFound();

        if (tenant.status === 'read_only' && def.method !== 'GET' && !def.allowWhenReadOnly) {
          throw new HttpError(
            403,
            'TENANT_READ_ONLY',
            'This workspace is read-only. Renew the subscription to make changes.',
          );
        }

        let claims = null;
        if (def.auth === 'user') {
          const token = bearer(req);
          claims = token ? await verifyAccessToken(deps.config, token) : null;
          if (!claims) throw unauthorized();
          // A token issued by another tenant is presented on this host: behave as if nothing exists here.
          if (claims.tid !== tenant.id) throw notFound();
        }

        const idem = idempotencyOf(req, def);
        const afterCommit: (() => Promise<void>)[] = [];
        const run = () =>
          withTenant(deps.db, tenant.id, async (trx) => {
            afterCommit.length = 0; // a retried attempt starts clean
            let user: CurrentUser | null = null;
            if (def.auth === 'user' && claims) {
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
              reply.header('x-session-idle-remaining', String(s.idleRemainingSec));
              if (def.permission !== 'signed-in' && !u.permissions.has(def.permission)) throw forbidden();
              user = u;
            }
            // Validate input only after sign-in and permission checks: callers who may not use this route
            // learn nothing about its input format.
            const params = parse(def.params, req.params, 'path parameters');
            const query = parse(def.query, req.query, 'query');
            const file = def.upload ? await readUpload(req, def.upload.maxBytes) : null;
            const body = def.upload ? undefined : parse(def.body, req.body, 'request body');
            const ctx: Ctx = {
              req,
              reply,
              deps,
              tenant,
              trx,
              user,
              params,
              query,
              body,
              file,
              ip: req.ip,
              audit: (e) =>
                writeAudit(trx, { tenantId: tenant.id, actorUserId: user?.id ?? null, ip: req.ip }, e),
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
                  status_code: out === undefined ? 204 : reply.statusCode,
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
          if (!idem || !claims) throw e;
          const prev = await withTenant(deps.db, tenant.id, (trx) =>
            findReplay(trx, tenant.id, claims.sub, idem),
          );
          if (!prev) throw e;
          result = prev;
        }

        if (isReplay(result)) {
          reply.header('idempotent-replay', 'true');
          return result.status === 204 ? reply.code(204).send() : reply.code(result.status).send(result.body);
        }
        if (result === IDLE) throw sessionIdle(deps.config.idleTimeoutMin);
        for (const fn of afterCommit) {
          fn().catch((e: unknown) => req.log.error({ err: e }, 'after-commit task failed'));
        }
        if (reply.sent) return reply;
        return result ?? reply.code(204).send();
      },
    });
  }
}
