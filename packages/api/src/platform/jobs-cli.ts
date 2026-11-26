// pnpm jobs:run
// Runs the scheduled jobs once for every tenant (reminders, daily digest, Idempotency-Key purge) and prints the
// summary. The web server already runs them every JOBS_INTERVAL_MINUTES; use this when that is 0 (an outside
// scheduler) or to bring reminders up to date by hand. Exit code 1 if a tenant step failed.
import { loadConfig } from '../config';
import { openAppDb } from '../db';
import { createMailer } from '../services/mail';
import { runJobsOnce } from './jobs';
import { openPlatformDb } from './tenants';

const config = loadConfig();
const platform = openPlatformDb(config, 1);
const db = openAppDb(config);
try {
  const s = await runJobsOnce({ db, platform, mailer: createMailer(config), config });
  console.log(
    `tenants ${s.tenants}, reminders opened ${s.opened}, resolved ${s.resolved}, digests ${s.digests}, ` +
      `old keys purged ${s.purgedKeys}, ${s.ms} ms`,
  );
  for (const f of s.failed) console.error(`FAILED ${f.tenantId} ${f.step}: ${f.error}`);
  if (s.failed.length) process.exitCode = 1;
} catch (e) {
  console.error('jobs failed:', e);
  process.exitCode = 2;
} finally {
  await db.destroy();
  await platform.destroy();
}
