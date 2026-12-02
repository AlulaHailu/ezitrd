// "/": the landing page (D-147). D-152: one address for every business; the app is at /login, /dashboard, ...
import { sitePage } from '@/server/site';

export const dynamic = 'force-dynamic';

export function GET(): Promise<Response> {
  return sitePage('landing');
}
