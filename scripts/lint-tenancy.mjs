// pnpm lint:tenancy — cheap grep-style guards for the rules in CLAUDE.md that types alone cannot enforce.
// Fails (exit 1) and prints file:line for every violation. Test files and the test harness are exempt
// where noted, because tests legitimately need the platform role to seed data.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SCAN = ['apps', 'packages'];
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'coverage']);

const isTest = (f) => /(^|\/)test\//.test(f) || /\.test\.tsx?$/.test(f) || f === 'packages/db/src/testing.ts';

const RULES = [
  {
    name: 'platform (BYPASSRLS) connection used outside packages/api/src/platform',
    pattern: /\b(createPlatformDb|withPlatform|PlatformDb|PlatformTx)\b/,
    allowed: (f) => f.startsWith('packages/db/') || f.startsWith('packages/api/src/platform/') || isTest(f),
  },
  {
    name: 'app pool created outside the single API wiring file',
    pattern: /\bcreateAppDb\b/,
    allowed: (f) => f.startsWith('packages/db/') || f === 'packages/api/src/db.ts' || isTest(f),
  },
  {
    name: 'raw pg Pool/Client outside packages/db',
    pattern: /new\s+(pg\.)?(Pool|Client)\s*\(/,
    allowed: (f) => f.startsWith('packages/db/'),
  },
  {
    name: 'stock tables written outside packages/stock-engine',
    pattern:
      /(insertInto|updateTable|deleteFrom)\(\s*['"](stock_balance|stock_movement|batch)['"]|\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(stock_balance|stock_movement|batch)\b/i,
    allowed: (f) => f.startsWith('packages/stock-engine/') || isTest(f),
  },
  {
    name: 'tenant id read from the request (must come from the verified session)',
    pattern: /(body|query|params|headers)\s*(\.|\[['"])\s*(tenant_?id|tenantId|x-tenant)/i,
    allowed: () => false,
  },
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) yield p;
  }
}

const problems = [];
for (const top of SCAN) {
  let files;
  try {
    files = [...walk(join(root, top))];
  } catch {
    continue;
  }
  for (const abs of files) {
    const f = relative(root, abs).split(sep).join('/');
    const lines = readFileSync(abs, 'utf8').split('\n');
    for (const rule of RULES) {
      if (rule.allowed(f)) continue;
      lines.forEach((line, i) => {
        if (rule.pattern.test(line)) problems.push(`${f}:${i + 1}  ${rule.name}\n    ${line.trim()}`);
      });
    }
  }
}

if (problems.length) {
  console.error(`lint:tenancy found ${problems.length} problem(s):\n\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('lint:tenancy OK');
