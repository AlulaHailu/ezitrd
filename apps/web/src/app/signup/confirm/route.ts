// "/signup/confirm?token=...": the page the signup email links to (D-147). Opening it changes nothing; the person
// presses a button that POSTs /api/signup/confirm (mail scanners open links).
import { sitePage } from '@/server/site';

export const dynamic = 'force-dynamic';

export function GET(): Promise<Response> {
  return sitePage('confirm');
}
