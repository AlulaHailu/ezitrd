// Scheduled jobs (Phase 5, D-140). docs/05 §1: the PLATFORM connection only lists tenant ids; each tenant is then
// processed on the APP connection inside withTenant (RLS on), one tenant at a time, so a job can never mix tenants.
// A failure in one tenant is logged and the others still run.
//
//   1. reminders: syncReminders (open / refresh / resolve)       -> packages/api/src/insight/reminders.ts
//   2. daily email digest (from 07:00 local, once per user/day)   -> packages/api/src/insight/digest.ts
//   3. purge Idempotency-Key rows older than 24 h (D-95)
//   0. (platform, before the tenants) trials past their end -> read-only; old signup rows deleted (D-147)
//
// Run by the web server every JOBS_INTERVAL_MINUTES (startJobScheduler, from apps/web/src/instrumentation.ts) or
// once by `pnpm jobs:run`.
import { sql, withTenant, type AppDb, type PlatformDb } from '@ezitrd/db';
import type { Logger } from 'pino';
import type { Config } from '../config';
import { sendDigests } from '../insight/digest';
import { syncReminders } from '../insight/reminders';
import type { Mailer } from '../services/mail';
import { runPeriodEnd } from './billing';
import { expireTrials } from './signup';
import { openPlatformDb } from './tenants';

export interface JobDeps {
  db: AppDb;
  platform: PlatformDb;
  mailer: Mailer;
  config: Config;
  logger?: Pick<Logger, 'info' | 'error' | 'warn'>;
}

export interface JobSummary {
  tenants: number;
  opened: number;
  resolved: number;
  digests: number;
  purgedKeys: number;
  trialsEnded: number;
  graceStarted: number;
  graceEnded: number;
  failed: { tenantId: string; step: string; error: string }[];
  ms: number;
}

/** Hours an Idempotency-Key is kept (D-95, ESTIMATED). */
const IDEMPOTENCY_KEEP_HOURS = 24;

export async function runJobsOnce(
  deps: JobDeps,
  opts: { now?: Date; only?: string[] } = {},
): Promise<JobSummary> {
  const started = Date.now();
  // Before listing tenants, so a trial that just ended already counts as read-only below.
  let trialsEnded = 0;
  if (!opts.only) {
    try {
      trialsEnded = await expireTrials(deps.platform);
    } catch (e) {
      deps.logger?.error({ err: e }, 'scheduled job step failed: trials');
    }
  }
  // D-153: a paid period that ended -> grace (3 working days) -> read-only. Addis Ababa dates.
  let graceStarted = 0;
  let graceEnded = 0;
  if (!opts.only) {
    try {
      const p = await runPeriodEnd(deps.platform, opts.now ?? new Date());
      graceStarted = p.graceStarted;
      graceEnded = p.readOnly;
    } catch (e) {
      deps.logger?.error({ err: e }, 'scheduled job step failed: paid periods');
    }
  }
  // Closed tenants are skipped. read_only / grace tenants still get reminders (they can read).
  let q = deps.platform.selectFrom('tenant').select('id').where('status', '<>', 'closed').orderBy('id');
  if (opts.only)
    q = q.where('id', 'in', opts.only.length ? opts.only : ['00000000-0000-0000-0000-000000000000']);
  const tenants = await q.execute();

  const s: JobSummary = {
    tenants: tenants.length,
    opened: 0,
    resolved: 0,
    digests: 0,
    purgedKeys: 0,
    trialsEnded,
    graceStarted,
    graceEnded,
    failed: [],
    ms: 0,
  };
  const step = async (tenantId: string, name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      s.failed.push({ tenantId, step: name, error });
      deps.logger?.error({ tenantId, step: name, err: e }, 'scheduled job step failed');
    }
  };

  for (const { id } of tenants) {
    await step(id, 'reminders', async () => {
      const r = await withTenant(deps.db, id, (trx) => syncReminders(trx, id));
      s.opened += r.opened;
      s.resolved += r.resolved;
    });
    await step(id, 'digest', async () => {
      const r = await sendDigests(deps.db, id, deps.mailer, deps.config, {
        now: opts.now,
        onError: (to, err) => deps.logger?.error({ tenantId: id, to, err }, 'digest email failed'),
      });
      s.digests += r.sent;
    });
    await step(id, 'purge', async () => {
      const { rows } = await withTenant(deps.db, id, (trx) =>
        sql<{ id: string }>`
          DELETE FROM idempotency_key
          WHERE tenant_id = ${id} AND created_at < now() - make_interval(hours => ${IDEMPOTENCY_KEEP_HOURS})
          RETURNING id`.execute(trx),
      );
      s.purgedKeys += rows.length;
    });
  }
  s.ms = Date.now() - started;
  return s;
}

const KEY = Symbol.for('ezitrd.jobs.scheduler');

/**
 * Runs the jobs every config.jobsIntervalMin minutes in this process (first run one minute after start).
 * Safe to call more than once (next dev reloads): only one timer per process. 0 minutes = never.
 */
export function startJobScheduler(deps: Omit<JobDeps, 'platform'>): void {
  const g = globalThis as { [KEY]?: boolean };
  if (g[KEY] || deps.config.jobsIntervalMin <= 0) return;
  g[KEY] = true;
  // One platform connection, only for listing tenants (docs/05 §1).
  let platform: PlatformDb | null = null;
  let running = false;
  const tick = async () => {
    if (running) return; // the previous run is still going
    running = true;
    try {
      platform ??= openPlatformDb(deps.config, 1);
      const s = await runJobsOnce({ ...deps, platform });
      deps.logger?.info({ jobs: s }, 'scheduled jobs done');
    } catch (e) {
      deps.logger?.error({ err: e }, 'scheduled jobs failed');
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => void tick(), deps.config.jobsIntervalMin * 60_000).unref();
}
