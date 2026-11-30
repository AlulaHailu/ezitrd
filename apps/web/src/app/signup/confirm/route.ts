// "/signup/confirm?token=...": the page the signup email links to, on ezitrd.com only (D-147). Opening it
// changes nothing; the person presses a button that POSTs /api/signup/confirm (mail scanners open links).
import { notFoundResponse, sitePage } from '@/server/site';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return (await sitePage(request, 'confirm')) ?? notFoundResponse();
}
