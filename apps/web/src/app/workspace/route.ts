// "/workspace" was "type your workspace address" (D-147). D-152: one address for every business, so the sign-in
// page finds the business from the email and password. Old links and bookmarks land there.
import { redirectTo } from '@/server/site';

export const dynamic = 'force-dynamic';

export function GET(): Response {
  return redirectTo('/login');
}
