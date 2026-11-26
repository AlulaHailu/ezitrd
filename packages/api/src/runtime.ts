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
import { createMailer } from './services/mail';
import { LocalDiskStorage } from './services/storage';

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
        storage: new LocalDiskStorage(config.storageDir),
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
    handler = createHandler(deps, { logger });
  }
  return handler;
}
