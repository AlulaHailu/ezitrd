// "/am": the landing page in Amharic, on ezitrd.com only (D-147).
import { notFoundResponse, sitePage } from '@/server/site';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return (await sitePage(request, 'landing-am')) ?? notFoundResponse();
}
