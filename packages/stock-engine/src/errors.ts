// Typed errors. The API maps them to HTTP: NOT_FOUND 404, INVALID_STATE 409, INSUFFICIENT_STOCK 409,
// DATE_NOT_ALLOWED 422, VALIDATION 400, CREDIT_LIMIT 409 (the UI may confirm / override and retry). Any error thrown inside the transaction rolls everything back.
export type StockErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_STATE'
  | 'INSUFFICIENT_STOCK'
  | 'DATE_NOT_ALLOWED'
  | 'VALIDATION'
  | 'CREDIT_LIMIT';

export class StockError extends Error {
  constructor(
    readonly code: StockErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'StockError';
  }
}

export const notFound = (what: string, id: string) => new StockError('NOT_FOUND', `${what} not found`, { id });

export const invalidState = (what: string, status: string, expected: string) =>
  new StockError('INVALID_STATE', `${what} is ${status}; expected ${expected}`, { status, expected });

export const insufficient = (itemId: string, storeId: string, requested: string, available: string) =>
  new StockError('INSUFFICIENT_STOCK', 'Not enough stock', { itemId, storeId, requested, available });

export const validation = (message: string, details: Record<string, unknown> = {}) =>
  new StockError('VALIDATION', message, details);
