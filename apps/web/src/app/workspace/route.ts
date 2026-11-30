// "/workspace": log in from ezitrd.com: type (or find) your workspace address, then go to <workspace>/login
// (D-147). On any other address (a mistyped workspace) it sends you to the one on ezitrd.com.
import { apexUrl, sitePage, redirectTo } from '@/server/site';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return (await sitePage(request, 'workspace')) ?? redirectTo(apexUrl(request, '/workspace'));
}
