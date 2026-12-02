// pnpm billing:activate --workspace abebe-trading --plan business --period month [--from 2026-12-01] [--reference CBE-123]
// The owner has confirmed a payment (manual activation until Chapa is integrated, D-147):
//   - a workspace that exists (trial, read-only after the trial, or active) -> active on this plan for one period
//   - a confirmed paid signup still held for this address -> the workspace is created active and the new Admin
//     gets the email with the link to choose a password
import { parseArgs } from 'node:util';
import { loadConfig } from '../config';
import { createMailer } from '../services/mail';
import { BillingError } from './billing';
import { activatePlan, SignupError, type Outbox } from './signup';
import { openPlatformDb } from './tenants';

const { values } = parseArgs({
  options: {
    workspace: { type: 'string' },
    plan: { type: 'string' },
    period: { type: 'string', default: 'month' },
    from: { type: 'string' },
    reference: { type: 'string' },
    note: { type: 'string' },
  },
});

const plan = values.plan;
const period = values.period;
if (
  !values.workspace ||
  (plan !== 'starter' && plan !== 'business') ||
  (period !== 'month' && period !== 'year')
) {
  console.error(
    'Usage: pnpm billing:activate --workspace <name> --plan starter|business --period month|year [--from YYYY-MM-DD] [--reference TEXT] [--note TEXT]',
  );
  process.exit(1);
}
if (values.from && !/^\d{4}-\d{2}-\d{2}$/.test(values.from)) {
  console.error('--from must be a date like 2026-12-01');
  process.exit(1);
}

const config = loadConfig();
const db = openPlatformDb(config);
try {
  const outbox: Outbox = { mails: [] };
  const r = await activatePlan(
    db,
    config,
    {
      workspace: values.workspace,
      plan,
      period,
      from: values.from,
      reference: values.reference,
      note: values.note,
    },
    outbox,
  );
  const mailer = createMailer(config);
  for (const m of outbox.mails) await mailer.send(m);
  console.log(
    `${r.created ? 'Created and activated' : 'Activated'} ${values.workspace} (${r.tenantId}): ${plan}, paid until ${r.periodEnd}.`,
  );
  if (r.created) console.log(`  Invite to choose a password sent to the Admin (${config.mail.transport}).`);
} catch (e) {
  console.error(e instanceof SignupError || e instanceof BillingError ? `Cannot activate: ${e.message}` : e);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
