// pnpm ops:check [--alert]
// B5: prints database size, connections, stock-ledger consistency, disk and backup age. Exit code 1 if anything
// needs attention. With --alert, also emails the report to OPS_ALERT_EMAIL when something does.
// Schedule it every hour on the server (docs/ops/deploy.md).
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { REPO_ROOT } from '@ezitrd/db';
import { loadConfig } from '../config';
import { createMailer } from '../services/mail';
import { evaluate, gatherFacts } from './ops-check';
import { openPlatformDb } from './tenants';

const { values } = parseArgs({ options: { alert: { type: 'boolean', default: false } } });
const config = loadConfig();
const backupDir = process.env.BACKUP_DIR ? resolve(REPO_ROOT, process.env.BACKUP_DIR) : null;
const db = openPlatformDb(config);
try {
  const findings = evaluate(
    await gatherFacts(db, { dbLimitMb: config.ops.dbLimitMb, backupDir }),
  );
  const report = findings.map((f) => `${f.level === 'warn' ? 'WARN' : 'ok  '}  ${f.text}`).join('\n');
  console.log(report);
  const warn = findings.some((f) => f.level === 'warn');
  if (warn) process.exitCode = 1;
  if (warn && values.alert && config.ops.alertEmail) {
    await createMailer(config).send({
      to: config.ops.alertEmail,
      subject: `EziTrd ops check: attention needed (${hostname()})`,
      text: `${report}\n\nChecked ${new Date().toISOString()} on ${hostname()}.`,
    });
  }
} catch (e) {
  console.error('ops check failed:', e);
  process.exitCode = 2;
} finally {
  await db.destroy();
}
