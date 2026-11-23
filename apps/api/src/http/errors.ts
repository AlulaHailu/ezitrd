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
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, 'BAD_REQUEST', msg, details);
export const conflict = (msg: string) => new HttpError(409, 'CONFLICT', msg);
