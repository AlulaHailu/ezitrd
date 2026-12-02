// API configuration from environment (.env in dev, real env in CI/production). Validated once at startup.
import { createHash } from 'node:crypto';
import { loadEnv } from '@ezitrd/db';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PG_DATABASE: z.string().default('ezitrd_dev'),
  /** Most connections the app pool opens. Keep app + platform (2) + migrations/backup under the database plan's
   *  limit (Alet Solo 10, Pro 25). */
  PG_APP_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  /** D-129: how many proxies in front of us append to X-Forwarded-For (0 = none: the header is ignored). */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  MAIL_TRANSPORT: z.enum(['smtp', 'console']).default('console'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  /** B4: a real sending service needs a login. Empty = no login (Mailpit). With a login, STARTTLS is required
   *  (port 587); SMTP_SECURE=true = TLS from the first byte (port 465). */
  SMTP_USER: z.string().default(''),
  SMTP_PASSWORD: z.string().default(''),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  /** B5: where `pnpm ops:check --alert` sends warnings (empty = print only). */
  OPS_ALERT_EMAIL: z.string().default(''),
  /** B5: database size limit of the plan in MB (Alet managed PostgreSQL Pro = 5 GiB); warn at 80 %. */
  OPS_DB_LIMIT_MB: z.coerce.number().int().min(1).default(5120),
  MAIL_FROM: z.string().default('EziTrd <no-reply@ezitrd.local>'),
  /** B4 (D-148): where replies to our emails go (e.g. support@ezitrd.com). Empty = no Reply-To header. */
  MAIL_REPLY_TO: z.string().default(''),
  /** D-152: the one address of the whole system (landing page and app), for links in emails. No trailing slash. */
  PUBLIC_WEB_URL: z
    .string()
    .url()
    .default('http://localhost:3000')
    .transform((u) => u.replace(/\/+$/, '')),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  /** Argon2id cost: OWASP's setting, 19 MiB and 2 passes (D-128), so a sign-in fits the 256 MiB app.
   *  Each hash stores its own cost: older hashes still verify and are re-hashed at the next sign-in. */
  ARGON2_MEMORY_KIB: z.coerce.number().int().min(1024).default(19456),
  ARGON2_TIME_COST: z.coerce.number().int().min(1).default(2),
  /** Phase 5 (D-140): how often the server runs the scheduled jobs (reminders, digest, purge). 0 = never
   *  (browser tests; or when `pnpm jobs:run` is run by an outside scheduler instead). 10 is ESTIMATED. */
  JOBS_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(1440).default(10),
  /** D-145: a production build on this PC (browser tests, load check) may use localhost, http links and console
   *  mail. Refused on a real domain, so it can never switch the production check off on the server. */
  ALLOW_LOCAL_SETTINGS: z.enum(['true', 'false']).default('false'),
  /** D-153: the platform admin console. Both unset = console off (every /api/admin/* answer is 404). Two different
   *  secrets, never JWT_SECRET: one signs console tokens, the other encrypts the staff members' authenticator secrets. */
  PLATFORM_JWT_SECRET: z.string().default(''),
  PLATFORM_TOTP_KEY: z.string().default(''),
  /** D-149: offer Amharic on the screens. Off until a native speaker has reviewed the Amharic texts (Q22). */
  AMHARIC_UI: z.enum(['on', 'off']).default('on'), // owner reviews the Amharic himself (Q22, 2026-12-01)
});

type Env = z.infer<typeof schema>;

const isLocalHost = (host: string) =>
  host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local');

/** D-145: settings a production server must have. A forgotten variable would otherwise fall back to a dev default
 *  and only show later: email links to localhost, invites that stay in the log, no business found at all. */
function productionProblems(e: Env): string[] {
  const host = new URL(e.PUBLIC_WEB_URL).hostname.toLowerCase();
  if (e.ALLOW_LOCAL_SETTINGS === 'true') {
    return isLocalHost(host)
      ? []
      : [
          `ALLOW_LOCAL_SETTINGS=true is only for a production build on this PC (PUBLIC_WEB_URL on localhost), not ${host}`,
        ];
  }
  const p: string[] = [];
  if (isLocalHost(host)) p.push(`PUBLIC_WEB_URL must be the real address (e.g. https://ezitrd.com), not ${host}`);
  if (!e.PUBLIC_WEB_URL.startsWith('https://'))
    p.push(`PUBLIC_WEB_URL must start with https:// (now ${e.PUBLIC_WEB_URL})`);
  if (e.MAIL_TRANSPORT !== 'smtp')
    p.push('MAIL_TRANSPORT must be smtp (console only writes emails to the log)');
  if (isLocalHost(e.SMTP_HOST.toLowerCase()))
    p.push(`SMTP_HOST must be the sending service, not ${e.SMTP_HOST}`);
  if (!e.SMTP_USER || !e.SMTP_PASSWORD)
    p.push('SMTP_USER and SMTP_PASSWORD must be set (the sending service login)');
  if (/@[^>\s]*\.(local|localhost)>?$/i.test(e.MAIL_FROM.trim()))
    p.push(`MAIL_FROM must be an address on the real domain, not ${e.MAIL_FROM}`);
  if (e.COOKIE_SECURE === 'false')
    p.push('COOKIE_SECURE=false is not allowed in production (cookies over HTTPS only)');
  if (e.JWT_SECRET.length < 48) p.push('JWT_SECRET must be at least 48 characters (openssl rand -base64 48)');
  return p;
}

export type Config = {
  env: 'development' | 'test' | 'production';
  database: string;
  appPoolMax: number;
  trustedProxyHops: number;
  jwtSecret: Uint8Array;
  mail: {
    transport: 'smtp' | 'console';
    host: string;
    port: number;
    from: string;
    replyTo: string;
    user: string;
    password: string;
    secure: boolean;
  };
  ops: { alertEmail: string; dbLimitMb: number };
  jobsIntervalMin: number;
  /** D-152: e.g. https://ezitrd.com (no trailing slash). */
  publicWebUrl: string;
  cookieSecure: boolean;
  argon2: { memoryCost: number; timeCost: number };
  accessTokenTtlSec: number;
  idleTimeoutMin: number;
  activityThrottleSec: number;
  refreshBackstopHours: number;
  resetTokenTtlMin: number;
  inviteTokenTtlHours: number;
  /** D-149: Amharic may be chosen (AMHARIC_UI=on). */
  amharicUi: boolean;
  /** D-153: the platform admin console; null = off. */
  platformAdmin: { jwtSecret: Uint8Array; totpKey: Buffer } | null;
};

export function loadConfig(overrides: Record<string, string | undefined> = {}): Config {
  loadEnv();
  const e = schema.parse({ ...process.env, ...overrides });
  if (e.NODE_ENV === 'production') {
    const problems = productionProblems(e);
    if (problems.length > 0) {
      throw new Error(
        `Production settings are incomplete; the server will not start:\n- ${problems.join('\n- ')}`,
      );
    }
  }
  const platformAdmin = platformAdminConfig(e);
  return {
    env: e.NODE_ENV,
    database: e.PG_DATABASE,
    appPoolMax: e.PG_APP_POOL_MAX,
    trustedProxyHops: e.TRUSTED_PROXY_HOPS,
    jwtSecret: new TextEncoder().encode(e.JWT_SECRET),
    mail: {
      transport: e.MAIL_TRANSPORT,
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      from: e.MAIL_FROM,
      replyTo: e.MAIL_REPLY_TO.trim(),
      user: e.SMTP_USER,
      password: e.SMTP_PASSWORD,
      secure: e.SMTP_SECURE === 'true',
    },
    ops: { alertEmail: e.OPS_ALERT_EMAIL, dbLimitMb: e.OPS_DB_LIMIT_MB },
    jobsIntervalMin: e.JOBS_INTERVAL_MINUTES,
    publicWebUrl: e.PUBLIC_WEB_URL,
    cookieSecure: e.COOKIE_SECURE ? e.COOKIE_SECURE === 'true' : e.NODE_ENV === 'production',
    argon2: { memoryCost: e.ARGON2_MEMORY_KIB, timeCost: e.ARGON2_TIME_COST },
    accessTokenTtlSec: 15 * 60, // docs/05 §2: ≈15 min
    idleTimeoutMin: 15, // D-83 DECIDED: no user activity for 15 min -> signed out (no daily limit)
    activityThrottleSec: 60, // record activity from ordinary requests at most once a minute per session
    // Technical backstop only: one refresh token row is rotated well within 15 min while the user is active,
    // so this never ends a session that is in use. PROPOSED.
    refreshBackstopHours: 24,
    resetTokenTtlMin: 30, // docs/05 §2
    inviteTokenTtlHours: 72, // PROPOSED
    amharicUi: e.AMHARIC_UI === 'on',
    platformAdmin,
  };
}

/** D-153: both secrets or neither. Refuses short ones and a console secret equal to the business one (a business
 *  token must never verify as a console token, and the other way round). */
function platformAdminConfig(e: Env): Config['platformAdmin'] {
  const jwt = e.PLATFORM_JWT_SECRET;
  const key = e.PLATFORM_TOTP_KEY;
  if (!jwt && !key) return null;
  const p: string[] = [];
  if (jwt.length < 32) p.push('PLATFORM_JWT_SECRET must be at least 32 characters');
  if (key.length < 32) p.push('PLATFORM_TOTP_KEY must be at least 32 characters');
  if (jwt === e.JWT_SECRET) p.push('PLATFORM_JWT_SECRET must differ from JWT_SECRET');
  if (jwt && jwt === key) p.push('PLATFORM_JWT_SECRET and PLATFORM_TOTP_KEY must differ');
  if (p.length > 0) throw new Error('Platform admin console settings are wrong:\n- ' + p.join('\n- '));
  return { jwtSecret: new TextEncoder().encode(jwt), totpKey: createHash('sha256').update(key).digest() };
}

/** A link into the system for emails (D-152: one address for every business), e.g. https://ezitrd.com/login. */
export function webUrl(config: Config, path: string): string {
  return config.publicWebUrl + path;
}
