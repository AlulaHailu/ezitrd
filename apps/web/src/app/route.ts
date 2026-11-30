// "/": the landing page on ezitrd.com (D-147); on a tenant address, the app's dashboard (as before).
import { redirectTo, sitePage } from '@/server/site';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return (await sitePage(request, 'landing')) ?? redirectTo('/dashboard');
}
