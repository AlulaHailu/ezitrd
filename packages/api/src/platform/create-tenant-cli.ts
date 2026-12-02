// pnpm tenant:create --company "Addis Trading PLC" --admin-email owner@example.com [--admin-name "Owner"] [--subdomain addis]
// Creates a tenant with its defaults and emails an invite to the first Admin (who then chooses a password).
// D-152: everyone signs in at PUBLIC_WEB_URL/login; --subdomain is only the internal workspace code (CLI commands,
// export file names). Left out, it is made from the company name like a self-signup (e.g. addis-trading-plc-k3f9).
import { parseArgs } from 'node:util';
import { withPlatform } from '@ezitrd/db';
import { loadConfig } from '../config';
import { createMailer } from '../services/mail';
import { newWorkspaceCode } from './signup';
import { createTenant, openPlatformDb, TenantInputError } from './tenants';

const { values } = parseArgs({
  options: {
    subdomain: { type: 'string' },
    company: { type: 'string' },
    'admin-email': { type: 'string' },
    'admin-name': { type: 'string', default: '' },
  },
});

if (!values.company || !values['admin-email']) {
  console.error(
    'Usage: pnpm tenant:create --company "<Company PLC>" --admin-email <email> [--admin-name "<Full Name>"] [--subdomain <workspace code>]',
  );
  process.exit(1);
}

const config = loadConfig();
const db = openPlatformDb(config);
try {
  const code = values.subdomain ?? (await withPlatform(db, (trx) => newWorkspaceCode(trx, values.company!)));
  const r = await createTenant(db, config, {
    subdomain: code,
    companyName: values.company,
    adminEmail: values['admin-email'],
    adminName: values['admin-name'] ?? '',
  });
  await createMailer(config).send(r.mail);
  console.log(`Created tenant ${values.company} (workspace code ${code}, id ${r.tenantId}).`);
  console.log(`  invite to: ${values['admin-email']}`);
  // Show where the email went and where its link points (without the token), so an invite sent with dev
  // settings (Mailpit, localhost link) is seen at once, not when the new Admin says nothing arrived.
  const via =
    config.mail.transport === 'console' ? 'console (not emailed)' : `${config.mail.host}:${config.mail.port}`;
  console.log(`  sent via: ${via}`);
  console.log(`  link to:  ${new URL(r.inviteLink).origin}`);
  console.log(`  sign in:  ${config.publicWebUrl}/login`);
  if (config.mail.transport === 'console') console.log(`Invite link (dev): ${r.inviteLink}`);
} catch (e) {
  console.error(e instanceof TenantInputError ? `Cannot create tenant: ${e.message}` : e);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
