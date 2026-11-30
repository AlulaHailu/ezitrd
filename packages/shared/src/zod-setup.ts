// D-145: zod 4 probes once whether it may compile checks with `new Function`. Our Content-Security-Policy forbids
// eval, so the probe fails (zod catches it and falls back) but the browser still reports a policy violation on
// every page. `jitless` skips the probe and always uses the plain checks; same results, no violation.
// Imported first by index.ts so it runs before any schema is used.
import { z } from 'zod';

z.config({ jitless: true });
