// Runs the scheduled jobs once (`pnpm jobs:run`) against the browser-test database. The test server runs with
// JOBS_INTERVAL_MINUTES=0, so reminders only change when a test calls this.
import { execSync } from 'node:child_process';
import { WEB_PORT } from '../global-setup';
import { state } from './helpers';

export function runJobs(): string {
  return execSync('pnpm --silent jobs:run', {
    env: {
      ...process.env,
      PG_DATABASE: state().database,
      MAIL_TRANSPORT: 'console',
      PUBLIC_WEB_URL_TEMPLATE: `http://{subdomain}.localhost:${WEB_PORT}`,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
