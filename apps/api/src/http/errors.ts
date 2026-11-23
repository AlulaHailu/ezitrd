// Typed HTTP errors. Throwing one inside a route rolls back that request's transaction.
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Used for unknown ids AND for ids of other tenants: both look identical to the caller (docs/05, D-15). */
export const notFound = (what = 'Not found') => new HttpError(404, 'NOT_FOUND', what);
export const forbidden = (msg = 'You do not have permission to do this') =>
  new HttpError(403, 'FORBIDDEN', msg);
export const unauthorized = (msg = 'Please sign in') => new HttpError(401, 'UNAUTHORIZED', msg);
/** D-83: the web app recognises this code and shows "signed out after 15 minutes of inactivity". */
export const sessionIdle = (minutes: number) =>
  new HttpError(401, 'SESSION_IDLE', `You were signed out after ${minutes} minutes of inactivity.`);
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, 'BAD_REQUEST', msg, details);
export const conflict = (msg: string) => new HttpError(409, 'CONFLICT', msg);

/** PostgreSQL unique violation (23505) -> 409 with a readable message; anything else is rethrown.
 *  Handlers also check first for a friendly message; this catches the race where two requests insert at once. */
export async function uniqueOr409<T>(p: Promise<T>, msg: string): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict(msg);
    throw e;
  }
}
