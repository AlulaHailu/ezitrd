// Shared helpers for API tests: a real app on the throwaway database, in-memory mail and storage.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createAppDb, type AppDb, type PlatformDb } from '@ezitrd/db';
import { testDbs } from '@ezitrd/db/testing';
import { inject } from 'vitest';
import { buildApp } from '../src/app';
import { Passwords } from '../src/auth/crypto';
import { loadConfig, type Config } from '../src/config';
import type { Deps } from '../src/http/route';
import { createTenant } from '../src/platform/tenants';
import { MemoryMailer } from '../src/services/mail';
import { MemoryStorage } from '../src/services/storage';

export const PASSWORD = 'correct horse battery';

export interface TestEnv {
  app: FastifyInstance;
  deps: Deps;
  config: Config;
  db: AppDb;
  platform: PlatformDb;
  mailer: MemoryMailer;
  storage: MemoryStorage;
  close(): Promise<void>;
}

export function testConfig(database: string): Config {
  return loadConfig({
    PG_DATABASE: database,
    NODE_ENV: 'test',
    BASE_DOMAIN: 'ezitrd.test',
    TRUSTED_PROXIES: '127.0.0.1',
    JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
    ARGON2_MEMORY_KIB: '4096', // cheap hashes in tests only
    ARGON2_TIME_COST: '1',
    MAIL_TRANSPORT: 'console',
    PUBLIC_WEB_URL_TEMPLATE: 'http://{subdomain}.ezitrd.test',
  });
}

export async function startTestApp(opts: { appPoolMax?: number } = {}): Promise<TestEnv> {
  const database = inject('testDb');
  const config = testConfig(database);
  const { platform } = testDbs(database);
  const db = createAppDb({ database, max: opts.appPoolMax ?? 4 });
  const mailer = new MemoryMailer();
  const storage = new MemoryStorage();
  const deps: Deps = { config, db, mailer, storage, passwords: new Passwords(config.argon2) };
  const app = await buildApp(deps);
  return {
    app,
    deps,
    config,
    db,
    platform,
    mailer,
    storage,
    async close() {
      await app.close();
      await db.destroy();
      await platform.destroy();
    },
  };
}

export const hostOf = (subdomain: string) => `${subdomain}.ezitrd.test`;
export const uniq = (prefix: string) => `${prefix}-${randomBytes(3).toString('hex')}`;

/** A random untrusted client IP, so per-IP rate limits never couple unrelated tests. */
const randomIp = () => `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;

export interface Call {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  host: string;
  token?: string;
  body?: unknown;
  /** Sent exactly as given (bad JSON, other content types); set content-type in `headers`. */
  rawBody?: string | Buffer;
  cookie?: string;
  ip?: string;
  headers?: Record<string, string>;
}

export function call(app: FastifyInstance, c: Call): Promise<LightMyRequestResponse> {
  return app.inject({
    method: c.method ?? 'GET',
    url: c.url,
    remoteAddress: c.ip ?? randomIp(),
    headers: {
      host: c.host,
      ...(c.token ? { authorization: `Bearer ${c.token}` } : {}),
      ...(c.cookie ? { cookie: c.cookie } : {}),
      ...(c.headers ?? {}),
    },
    ...(c.rawBody !== undefined
      ? { payload: c.rawBody }
      : c.body !== undefined
        ? { payload: c.body as object }
        : {}),
  });
}

/** The refresh-token cookie from a response, as a Cookie header value. */
export function refreshCookie(res: LightMyRequestResponse): string | undefined {
  const c = res.cookies.find((x) => x.name === 'ezitrd_rt');
  return c && c.value ? `ezitrd_rt=${c.value}` : undefined;
}

export function tokenFromMail(mailer: MemoryMailer, to: string): string {
  const m = [...mailer.sent].reverse().find((x) => x.to === to);
  if (!m) throw new Error(`no mail to ${to}`);
  const match = /token=([A-Za-z0-9_-]+)/.exec(m.text);
  if (!match) throw new Error('no token in mail');
  return match[1]!;
}

export interface Session {
  token: string;
  cookie: string;
  userId: string;
  email: string;
}

export async function login(
  env: TestEnv,
  host: string,
  email: string,
  password = PASSWORD,
): Promise<Session> {
  const res = await call(env.app, {
    method: 'POST',
    url: '/api/auth/login',
    host,
    body: { email, password },
  });
  if (res.statusCode !== 200) throw new Error(`login failed ${res.statusCode}: ${res.body}`);
  const json = res.json();
  return { token: json.accessToken, cookie: refreshCookie(res)!, userId: json.user.id, email };
}

export interface TestTenant {
  id: string;
  subdomain: string;
  host: string;
  admin: Session;
}

/** Creates a tenant through the platform code path, accepts the Admin invite through the API, and signs in. */
export async function newTenant(
  env: TestEnv,
  opts: { subdomain?: string; adminEmail?: string } = {},
): Promise<TestTenant> {
  const subdomain = opts.subdomain ?? uniq('t');
  const adminEmail = opts.adminEmail ?? 'owner@example.com';
  const created = await createTenant(env.platform, env.config, {
    subdomain,
    companyName: `${subdomain} PLC`,
    adminEmail,
    adminName: 'Owner',
  });
  await env.mailer.send(created.mail);
  const host = hostOf(subdomain);
  const accept = await call(env.app, {
    method: 'POST',
    url: '/api/auth/accept-invite',
    host,
    body: { token: tokenFromMail(env.mailer, adminEmail), password: PASSWORD },
  });
  if (accept.statusCode !== 200) throw new Error(`accept-invite failed: ${accept.body}`);
  return { id: created.tenantId, subdomain, host, admin: await login(env, host, adminEmail) };
}

/** Admin invites a user with the given preset role; the user accepts and signs in. */
export async function addUser(
  env: TestEnv,
  t: TestTenant,
  roleCode: string,
  email = `${uniq(roleCode)}@example.com`,
): Promise<Session> {
  const roles = (await call(env.app, { url: '/api/roles', host: t.host, token: t.admin.token })).json()
    .roles as { id: string; code: string }[];
  const role = roles.find((r) => r.code === roleCode);
  if (!role) throw new Error(`no role ${roleCode}`);
  const res = await call(env.app, {
    method: 'POST',
    url: '/api/users',
    host: t.host,
    token: t.admin.token,
    body: { email, fullName: `${roleCode} user`, roleId: role.id },
  });
  if (res.statusCode !== 201) throw new Error(`create user failed: ${res.body}`);
  const accept = await call(env.app, {
    method: 'POST',
    url: '/api/auth/accept-invite',
    host: t.host,
    body: { token: tokenFromMail(env.mailer, email), password: PASSWORD },
  });
  if (accept.statusCode !== 200) throw new Error(`accept failed: ${accept.body}`);
  return login(env, t.host, email);
}
