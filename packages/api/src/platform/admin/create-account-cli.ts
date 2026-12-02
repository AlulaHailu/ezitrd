// pnpm admin:create --email a@b.c --name "Full Name" [--role owner|support]
// Creates a console staff account (D-153) and prints a one-time setup link (72 h): the person opens it, sets a
// password, scans a QR code with an authenticator app and saves 10 recovery codes. Run again for someone who has not
// finished setup to get a fresh link. The link is NOT emailed: pass it on yourself (it is a secret).
import { parseArgs } from 'node:util';
import { loadConfig } from '../../config';
import { openPlatformDb } from '../tenants';
import { createAccount, type StaffRole } from './accounts';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string', default: '' },
    role: { type: 'string', default: 'support' },
  },
});

if (!values.email || (values.role !== 'owner' && values.role !== 'support')) {
  console.error(
    'Usage: pnpm admin:create --email <email> --name "<Full Name>" [--role owner|support]  (default role: support)',
  );
  process.exit(1);
}

const config = loadConfig();
if (!config.platformAdmin) {
  console.error(
    'The console is off: set PLATFORM_JWT_SECRET and PLATFORM_TOTP_KEY (two different secrets, 32+ characters) in .env first.',
  );
  process.exit(1);
}
const db = openPlatformDb(config);
try {
  const r = await createAccount(db, config, {
    email: values.email,
    fullName: values.name ?? '',
    role: values.role as StaffRole,
  });
  console.log(`Console account ready: ${values.email} (${values.role}).`);
  console.log(
    'Give this link to that person (valid 72 hours, works once; it is a secret, do not post it anywhere):',
  );
  console.log(`  ${r.setupLink}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
