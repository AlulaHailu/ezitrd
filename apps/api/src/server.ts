// Starts the API. Listens on 127.0.0.1 by default so in dev it is reachable only through the Next.js proxy.
import { buildApp } from './app';
import { Passwords } from './auth/crypto';
import { loadConfig } from './config';
import { openAppDb } from './db';
import { createMailer } from './services/mail';
import { LocalDiskStorage } from './services/storage';

const config = loadConfig();
const db = openAppDb(config);
const app = await buildApp(
  {
    config,
    db,
    mailer: createMailer(config),
    storage: new LocalDiskStorage(config.storageDir),
    passwords: new Passwords(config.argon2),
  },
  { logger: true },
);
await app.listen({ host: process.env.API_HOST ?? '127.0.0.1', port: config.port });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app
      .close()
      .then(() => db.destroy())
      .then(() => process.exit(0));
  });
}
