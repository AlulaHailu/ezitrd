// The ONLY file in apps/web that may import the backend (@ezitrd/api); `pnpm lint:tenancy` enforces it.
// 'server-only' makes the build fail if browser code ever imports this file, so database code, secrets and
// password hashing can never end up in a page sent to the browser (D-127, docs/plans/backend-into-nextjs.md).
import 'server-only';
import { liveHandler, siteInfo, startScheduledJobs } from '@ezitrd/api/runtime';

/** Every /api/* request and /health go through the API's own handle(): tenant from Host, rate limit, auth,
 *  one withTenant transaction, permission, validation (docs/05). Next.js adds nothing and caches nothing. */
export function handleApi(request: Request): Promise<Response> {
  return liveHandler()(request);
}

/** Scheduled jobs in the same process (D-140): reminders, daily digest, purge. From instrumentation.ts. */
export function startJobs(): void {
  startScheduledJobs();
}

/** Landing-site pages (D-147): apex host or not, and the URLs the pages need. Used by src/server/site.ts. */
export function siteRequest(request: Request): { apex: boolean; tenantUrl: string; apexUrl: string } {
  return siteInfo(request);
}
