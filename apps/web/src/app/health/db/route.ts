// Readiness check for the uptime monitor (B5): { ok, db } after SELECT 1 on the app pool; 503 if the database is down.
import { handleApi } from '@/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handleApi;
