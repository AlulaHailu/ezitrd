// API configuration from environment (.env in dev, real env in CI/production). Validated once at startup.
import { loadEnv } from '@ezitrd/db';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PG_DATABASE: z.string().default('ezitrd_dev'),
  BASE_DOMAIN: z.string().min(1).default('localhost'),
  /** D-129: how many proxies in front of us append to X-Forwarded-For (0 = none: the header is ignored). */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /** D-129: read the tenant from X-Forwarded-Host instead of Host. Only for a front proxy known to rewrite Host. */
  TRUST_FORWARDED_HOST: z.enum(['true', 'false']).default('false'),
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
  /** Links in emails. {subdomain} is replaced with the tenant's subdomain. */
  PUBLIC_WEB_URL_TEMPLATE: z.string().default('http://{subdomain}.localhost:3000'),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  /** Argon2id cost: OWASP's setting, 19 MiB and 2 passes (D-128), so a sign-in fits the 256 MiB app.
   *  Each hash stores its own cost: older hashes still verify and are re-hashed at the next sign-in. */
  ARGON2_MEMORY_KIB: z.coerce.number().int().min(1024).default(19456),
  ARGON2_TIME_COST: z.coerce.number().int().min(1).default(2),
  /** Phase 5 (D-140): how often the server runs the scheduled jobs (reminders, digest, purge). 0 = never
   *  (browser tests; or when `pnpm jobs:run` is run by an outside scheduler instead). 10 is ESTIMATED. */
  JOBS_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(1440).default(10),
});

export type Config = {
  env: 'development' | 'test' | 'production';
  database: string;
  baseDomain: string;
  trustedProxyHops: number;
  trustForwardedHost: boolean;
  jwtSecret: Uint8Array;
  mail: {
    transport: 'smtp' | 'console';
    host: string;
    port: number;
    from: string;
    user: string;
    password: string;
    secure: boolean;
  };
  ops: { alertEmail: string; dbLimitMb: number };
  jobsIntervalMin: number;
  publicWebUrlTemplate: string;
  cookieSecure: boolean;
  argon2: { memoryCost: number; timeCost: number };
  accessTokenTtlSec: number;
  idleTimeoutMin: number;
  activityThrottleSec: number;
  refreshBackstopHours: number;
  resetTokenTtlMin: number;
  inviteTokenTtlHours: number;
};

export function loadConfig(overrides: Record<string, string | undefined> = {}): Config {
  loadEnv();
  const e = schema.parse({ ...process.env, ...overrides });
  return {
    env: e.NODE_ENV,
    database: e.PG_DATABASE,
    baseDomain: e.BASE_DOMAIN.toLowerCase(),
    trustedProxyHops: e.TRUSTED_PROXY_HOPS,
    trustForwardedHost: e.TRUST_FORWARDED_HOST === 'true',
    jwtSecret: new TextEncoder().encode(e.JWT_SECRET),
    mail: {
      transport: e.MAIL_TRANSPORT,
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      from: e.MAIL_FROM,
      user: e.SMTP_USER,
      password: e.SMTP_PASSWORD,
      secure: e.SMTP_SECURE === 'true',
    },
    ops: { alertEmail: e.OPS_ALERT_EMAIL, dbLimitMb: e.OPS_DB_LIMIT_MB },
    jobsIntervalMin: e.JOBS_INTERVAL_MINUTES,
    publicWebUrlTemplate: e.PUBLIC_WEB_URL_TEMPLATE,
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
  };
}

export function webUrl(config: Config, subdomain: string, path: string): string {
  return config.publicWebUrlTemplate.replace('{subdomain}', subdomain) + path;
}
