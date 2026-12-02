// The live handler for one running server (D-127): built from the environment, used only by the Next.js wiring
// file apps/web/src/server/api.ts. Tests build their own handler with createHandler() and test deps instead.
//
// The expensive parts (database pool, mail transport) are created once per process and kept on globalThis, so
// `next dev` re-running this module after a code change does not open a new pool each time. The handler itself
// (route table, rate-limit counters) is rebuilt with the module, so a code change takes effect without a restart.
import { pino, type Logger } from 'pino';
import { Passwords } from './auth/crypto';
import { loadConfig } from './config';
import { openAppDb } from './db';
import { createHandler, type Handler } from './http/handle';
import type { Deps } from './http/route';
import { createAdminHandler } from './platform/admin/handler';
import { createApexHandler } from './platform/apex';
import { startJobScheduler } from './platform/jobs';
import { createMailer } from './services/mail';

type Shared = { deps: Deps; logger: Logger };
const KEY = Symbol.for('ezitrd.api.shared');

function shared(): Shared {
  const g = globalThis as { [KEY]?: Shared };
  if (!g[KEY]) {
    const config = loadConfig();
    g[KEY] = {
      deps: {
        config,
        db: openAppDb(config),
        mailer: createMailer(config),
        passwords: new Passwords(config.argon2),
      },
      logger: pino(),
    };
  }
  return g[KEY];
}

let handler: Handler | null = null;

/** The handler for this process. Configuration errors (e.g. a missing JWT_SECRET) surface on the first request. */
export function liveHandler(): Handler {
  if (!handler) {
    const { deps, logger } = shared();
    handler = createHandler(deps, {
      logger,
      apex: createApexHandler({ config: deps.config, mailer: deps.mailer, logger }),
      admin: createAdminHandler({
        config: deps.config,
        mailer: deps.mailer,
        passwords: deps.passwords,
        logger,
      }),
    });
  }
  return handler;
}

/** Starts the scheduled jobs (reminders, digest, purge) in this process, every JOBS_INTERVAL_MINUTES (D-140).
 *  Called once from apps/web/src/instrumentation.ts when the Node.js server starts. */
export function startScheduledJobs(): void {
  const { deps, logger } = shared();
  startJobScheduler({ db: deps.db, mailer: deps.mailer, config: deps.config, logger });
}

/** For the landing-site pages in apps/web (D-147): the system's one address (D-152), e.g. https://ezitrd.com. */
export function siteUrl(): string {
  return shared().deps.config.publicWebUrl;
}
