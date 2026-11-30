// pnpm tenant:create --subdomain addis --company "Addis Trading PLC" --admin-email owner@example.com --admin-name "Owner"
// Creates a tenant with its defaults and emails an invite to the first Admin (who then chooses a password).
import { parseArgs } from 'node:util';
import { loadConfig } from '../config';
import { createMailer } from '../services/mail';
import { createTenant, openPlatformDb, TenantInputError } from './tenants';

const { values } = parseArgs({
  options: {
    subdomain: { type: 'string' },
    company: { type: 'string' },
    'admin-email': { type: 'string' },
    'admin-name': { type: 'string', default: '' },
  },
});

if (!values.subdomain || !values.company || !values['admin-email']) {
  console.error(
    'Usage: pnpm tenant:create --subdomain <name> --company "<Company PLC>" --admin-email <email> [--admin-name "<Full Name>"]',
  );
  process.exit(1);
}

const config = loadConfig();
const db = openPlatformDb(config);
try {
  const r = await createTenant(db, config, {
    subdomain: values.subdomain,
    companyName: values.company,
    adminEmail: values['admin-email'],
    adminName: values['admin-name'] ?? '',
  });
  await createMailer(config).send(r.mail);
  console.log(`Created tenant ${values.subdomain} (${r.tenantId}). Invite sent to ${values['admin-email']}.`);
  // Show where the email went and where its link points (without the token), so an invite sent with dev
  // settings (Mailpit, localhost link) is seen at once, not when the new Admin says nothing arrived.
  const via =
    config.mail.transport === 'console' ? 'console (not emailed)' : `${config.mail.host}:${config.mail.port}`;
  console.log(`  sent via: ${via}`);
  console.log(`  link to:  ${new URL(r.inviteLink).origin}`);
  if (config.mail.transport === 'console') console.log(`Invite link (dev): ${r.inviteLink}`);
} catch (e) {
  console.error(e instanceof TenantInputError ? `Cannot create tenant: ${e.message}` : e);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
