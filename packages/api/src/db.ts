// The ONLY place the app (ezitrd_app, NOBYPASSRLS) pool is created. `pnpm lint:tenancy` enforces this.
import { createAppDb, type AppDb } from '@ezitrd/db';
import type { Config } from './config';

export function openAppDb(config: Config): AppDb {
  return createAppDb({ database: config.database, max: config.appPoolMax });
}
