// Server entry for hosts that look for a server.js file (AletCloud runs it; without it Alet serves static files).
// Starts the Next.js production server exactly like `pnpm --filter @ezitrd/web start`:
// heap cap 256 MB (D-130/D-136), port from PORT. Run `pnpm --filter @ezitrd/web build` first.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), 'apps', 'web');
const next = path.join(web, 'node_modules', 'next', 'dist', 'bin', 'next');

const child = spawn(process.execPath, ['--max-old-space-size=256', next, 'start'], {
  cwd: web,
  stdio: 'inherit',
  env: process.env,
});

// Pass stop signals on, so the host's restart/stop shuts Next.js down cleanly.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
