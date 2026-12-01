import { defineConfig } from 'vitest/config';

// Three test projects:
//   unit     pure logic, no database                      (*.test.ts under packages/shared, apps/*/src)
//   int      integration tests on a real throwaway DB      (*.int.test.ts)
//   tenancy  cross-tenant isolation suite, docs/05 §8      (*.tenancy.test.ts)   ->  pnpm test:tenancy
// DB projects run files one at a time (fileParallelism: false): lighter on an 8 GB machine, and no
// interference between files sharing the throwaway database.
const dbProject = (name: string, include: string[]) => ({
  test: {
    name,
    include,
    exclude: ['**/node_modules/**'],
    globalSetup: ['packages/db/test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/src/**/*.test.ts',
            'packages/*/test/**/*.test.ts',
            'apps/*/src/**/*.test.ts',
            'apps/*/test/**/*.test.ts',
            'eslint-local/**/*.test.ts',
          ],
          exclude: ['**/node_modules/**', '**/*.int.test.ts', '**/*.tenancy.test.ts'],
        },
      },
      dbProject('int', ['**/*.int.test.ts']),
      dbProject('tenancy', ['**/*.tenancy.test.ts']),
    ],
  },
});
