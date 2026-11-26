// pnpm db:bootstrap | db:migrate | db:lint | db:types | db:backup | db:restore-drill <file>   (all act on PG_DATABASE, default ezitrd_dev)
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { connectionConfig, devDatabaseName, REPO_ROOT } from './env';
import { backup, restoreDrill } from './backup';
import { bootstrap, lintRls, migrate } from './migrate';

const log = (m: string) => console.log(`  ${m}`);

async function main(cmd: string | undefined): Promise<void> {
  const db = devDatabaseName();
  switch (cmd) {
    case 'bootstrap':
      await bootstrap(db, log);
      return;
    case 'migrate': {
      const applied = await migrate(db, log);
      if (applied.length === 0) log('nothing to apply');
      return;
    }
    case 'lint-rls':
      await lintRls(db);
      log(`assert_rls_coverage() passed on ${db}`);
      return;
    case 'types': {
      // Generate TypeScript types for every table from the live dev database (as the migrator, who owns it).
      const c = connectionConfig('migrator', db);
      const url = `postgres://${c.user}:${encodeURIComponent(c.password)}@${c.host}:${c.port}/${c.database}`;
      // DATE columns are parsed as 'YYYY-MM-DD' strings (see pools.ts) to avoid timezone shifts.
      const bin = join(REPO_ROOT, 'packages/db/node_modules/kysely-codegen/dist/cli/bin.js');
      execFileSync(
        process.execPath,
        [bin, '--dialect', 'postgres', '--default-schema', 'public', '--include-pattern', 'public.*',
          '--numeric-parser', 'string', '--date-parser', 'string',
          '--out-file', join(REPO_ROOT, 'packages/db/src/schema.ts')],
        { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } },
      );
      return;
    }
    case 'backup':
      await backup(db, log);
      return;
    case 'restore-drill': {
      const file = process.argv.slice(3).find((a) => !a.startsWith('--'));
      if (!file) throw new Error('usage: pnpm db:restore-drill <path/to/file.dump> [--keep]');
      const r = await restoreDrill(file, { keep: process.argv.includes('--keep') });
      for (const l of r.lines) console.log(l);
      console.log(r.ok ? 'RESTORE DRILL PASSED' : 'RESTORE DRILL FAILED');
      if (!r.ok) process.exitCode = 1;
      return;
    }
    default:
      throw new Error(`unknown command: ${cmd}`);
  }
}

main(process.argv[2]).catch((e: unknown) => {
  console.error(`ERROR: ${(e as Error).message}`);
  process.exit(1);
});
