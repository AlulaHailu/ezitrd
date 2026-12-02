// Shared helpers for API tests: the real handler (handle.ts) on the throwaway database, with in-memory mail.
// Requests go through handle() exactly as Next.js will send them, without a network.
import { randomBytes } from 'node:crypto';
import { createAppDb, type AppDb, type PlatformDb } from '@ezitrd/db';
import { testDbs } from '@ezitrd/db/testing';
import { inject } from 'vitest';
import { Passwords } from '../src/auth/crypto';
import { loadConfig, type Config } from '../src/config';
import { createHandler, type Handler } from '../src/http/handle';
import type { Deps } from '../src/http/route';
import { createTenant } from '../src/platform/tenants';
import { MemoryMailer } from '../src/services/mail';

export const PASSWORD = 'correct horse battery';

export interface TestEnv {
  app: Handler;
  deps: Deps;
  config: Config;
  db: AppDb;
  platform: PlatformDb;
  mailer: MemoryMailer;
  close(): Promise<void>;
}

export function testConfig(database: string): Config {
  return loadConfig({
    PG_DATABASE: database,
    NODE_ENV: 'test',
    TRUSTED_PROXY_HOPS: '1', // call() sends the client IP as X-Forwarded-For, like the proxy in front of us
    JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
    ARGON2_MEMORY_KIB: '4096', // cheap hashes in tests only
    ARGON2_TIME_COST: '1',
    MAIL_TRANSPORT: 'console',
    PUBLIC_WEB_URL: 'http://ezitrd.test',
    PLATFORM_JWT_SECRET: 'test-only-console-secret-long-enough-0987654321',
    PLATFORM_TOTP_KEY: 'test-only-console-totp-key-long-enough-5555555',
    OPS_ALERT_EMAIL: 'ops@ezitrd.test',
  });
}

export async function startTestApp(opts: { appPoolMax?: number } = {}): Promise<TestEnv> {
  const database = inject('testDb');
  const config = testConfig(database);
  const { platform } = testDbs(database);
  const db = createAppDb({ database, max: opts.appPoolMax ?? 4 });
  const mailer = new MemoryMailer();
  const deps: Deps = { config, db, mailer, passwords: new Passwords(config.argon2) };
  const app = createHandler(deps);
  return {
    app,
    deps,
    config,
    db,
    platform,
    mailer,
    async close() {
      await db.destroy();
      await platform.destroy();
    },
  };
}

/** D-152: the host no longer chooses a tenant. Tests still give each tenant its own host name, only so that
 *  login(env, t.host, email) knows which business is meant when the same email is in several (workspaceId). */
export const hostOf = (subdomain: string) => `${subdomain}.ezitrd.test`;
const tenantOfHost = new Map<string, string>();
export const uniq = (prefix: string) => `${prefix}-${randomBytes(3).toString('hex')}`;

/** A random client IP, so per-IP rate limits never couple unrelated tests. */
const randomIp = () => `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;

export interface Call {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  /** Any host: it chooses nothing since D-152 (default ezitrd.test). */
  host?: string;
  token?: string;
  body?: unknown;
  /** Sent exactly as given (bad JSON, other content types); set content-type in `headers`. */
  rawBody?: string | Buffer;
  cookie?: string;
  ip?: string;
  headers?: Record<string, string>;
}

/** The response shape the tests use (the same names light-my-request had, so the tests did not change). */
export interface TestResponse {
  statusCode: number;
  /** Lower-case names; set-cookie is an array. */
  headers: Record<string, string | string[]>;
  body: string;
  rawPayload: Buffer;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json(): any;
  cookies: TestCookie[];
}

export interface TestCookie {
  name: string;
  value: string;
  path?: string;
  domain?: string;
  maxAge?: number;
  expires?: Date;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

/** One Set-Cookie header -> its parts. */
function parseSetCookie(header: string): TestCookie {
  const [pair, ...attrs] = header.split(';');
  const eq = pair!.indexOf('=');
  const c: TestCookie = {
    name: pair!.slice(0, eq).trim(),
    value: decodeURIComponent(pair!.slice(eq + 1).trim()),
  };
  for (const a of attrs) {
    const [k, ...v] = a.trim().split('=');
    const val = v.join('=');
    switch (k!.toLowerCase()) {
      case 'path':
        c.path = val;
        break;
      case 'domain':
        c.domain = val;
        break;
      case 'max-age':
        c.maxAge = Number(val);
        break;
      case 'expires':
        c.expires = new Date(val);
        break;
      case 'httponly':
        c.httpOnly = true;
        break;
      case 'secure':
        c.secure = true;
        break;
      case 'samesite':
        c.sameSite = val;
        break;
    }
  }
  return c;
}

export async function call(app: Handler, c: Call): Promise<TestResponse> {
  const headers = new Headers({
    host: c.host ?? 'ezitrd.test',
    'x-forwarded-for': c.ip ?? randomIp(),
    ...(c.token ? { authorization: `Bearer ${c.token}` } : {}),
    ...(c.cookie ? { cookie: c.cookie } : {}),
  });
  let body: string | Uint8Array | undefined;
  if (c.rawBody !== undefined) body = typeof c.rawBody === 'string' ? c.rawBody : new Uint8Array(c.rawBody);
  else if (c.body !== undefined) {
    body = JSON.stringify(c.body);
    headers.set('content-type', 'application/json');
  }
  for (const [k, v] of Object.entries(c.headers ?? {})) headers.set(k, v);
  const res = await app(
    new Request(`http://${c.host ?? 'ezitrd.test'}${c.url}`, { method: c.method ?? 'GET', headers, body }),
  );

  const raw = Buffer.from(await res.arrayBuffer());
  const out: Record<string, string | string[]> = {};
  res.headers.forEach((value, name) => {
    if (name !== 'set-cookie') out[name] = value;
  });
  const setCookies = res.headers.getSetCookie();
  if (setCookies.length) out['set-cookie'] = setCookies;
  const text = raw.toString('utf8');
  return {
    statusCode: res.status,
    headers: out,
    body: text,
    rawPayload: raw,
    json: () => JSON.parse(text),
    cookies: setCookies.map(parseSetCookie),
  };
}

/** The refresh-token cookie from a response, as a Cookie header value. */
export function refreshCookie(res: TestResponse): string | undefined {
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
  // Test tenants share 'owner@example.com' and one password, so name the business (as after "choose a business").
  const workspaceId = tenantOfHost.get(host);
  const res = await call(env.app, {
    method: 'POST',
    url: '/api/auth/login',
    host,
    body: { email, password, ...(workspaceId ? { workspaceId } : {}) },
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
  tenantOfHost.set(host, created.tenantId);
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
