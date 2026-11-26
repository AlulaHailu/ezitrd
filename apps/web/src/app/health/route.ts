// Liveness check for the host: { ok: true } from the API's handle(), no database or tenant involved.
import { handleApi } from '@/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handleApi;
