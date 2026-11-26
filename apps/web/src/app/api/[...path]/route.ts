// All /api/* requests: handed unchanged to the API's handle() (apps/web/src/server/api.ts).
// nodejs runtime (argon2, sharp, pg are native/Node-only) and never cached: every answer depends on the
// tenant (Host) and the signed-in user.
import { handleApi } from '@/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handleApi;
export const POST = handleApi;
export const PUT = handleApi;
export const PATCH = handleApi;
export const DELETE = handleApi;
