// "/am": the landing page in Amharic (D-147).
import { sitePage } from '@/server/site';

export const dynamic = 'force-dynamic';

export function GET(): Promise<Response> {
  return sitePage('landing-am');
}
