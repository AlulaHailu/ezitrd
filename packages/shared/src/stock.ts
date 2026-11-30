// zod schemas for Phase 3 (purchasing and stock documents), shared by the API and the web forms.
// Money and quantities travel as STRINGS. Precision matches the database:
// quantity numeric(18,3), money numeric(18,2), unit price / unit cost numeric(18,4), exchange rate numeric(18,6).
// Every document body carries ALL its lines: saving a draft replaces the lines (simple and easy to check).
import { z } from 'zod';
import { moneyStr, qtyStr } from './catalog';
import { uuid } from './schemas';

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional();

/** Business date 'YYYY-MM-DD' that exists in the calendar (Gregorian; Ethiopian display is a UI concern, Q13). */
export const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-23')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Not a real date');

const nonZero = (s: string) => /[1-9]/.test(s);
export const posQtyStr = qtyStr.refine(nonZero, 'Must be more than 0');
export const posMoneyStr = moneyStr.refine(nonZero, 'Must be more than 0');
/** Signed quantity for adjustments: "+5", "5" or "-2.5"; never 0. */
export const signedQtyStr = z
  .string()
  .regex(/^[+-]?\d{1,15}(\.\d{1,3})?$/, 'Use a quantity like 5 or -2')
  .refine(nonZero, 'Cannot be 0')
  .transform((s) => s.replace(/^\+/, ''));
export const unitPriceStr = z.string().regex(/^\d{1,14}(\.\d{1,4})?$/, 'Use a price like 1420 or 1420.50');
export const exchangeRateStr = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, 'Use a rate like 56.5')
  .refine(nonZero, 'Must be more than 0');
const currency = z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter code like ETB or USD');

const MAX_LINES = 500;

/** List endpoints for documents: search by number or party name, optional status filter, paging. */
export const docListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.string().trim().max(30).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

// ---- Purchase orders (no stock effect) ----
const poLine = z.object({ itemId: uuid, qty: posQtyStr, unitPrice: unitPriceStr }).strict();
const poFields = {
  vendorId: uuid,
  orderDate: dateStr,
  expectedDeliveryDate: dateStr.nullable().optional(),
  deliverToStoreId: uuid.nullable().optional(),
  currency: currency.optional(),
  exchangeRate: exchangeRateStr.optional(),
  note: optText(1000),
  lines: z.array(poLine).min(1, 'Add at least one line').max(MAX_LINES),
};
export const createPurchaseOrderBody = z.object(poFields).strict();
export const updatePurchaseOrderBody = z.object(poFields).partial().strict();

// ---- Purchases (goods receipt) ----
export const ADDITIONAL_COST_KINDS = ['freight', 'customs', 'clearing', 'insurance', 'other'] as const;
export const ALLOCATION_METHODS = ['by_value', 'by_qty', 'manual'] as const;
export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'mobile_money', 'cheque', 'other'] as const;

const purchaseLine = z
  .object({
    itemId: uuid,
    qty: posQtyStr,
    unitPrice: unitPriceStr,
    orderLineId: uuid.nullable().optional(),
    /** Tax on only (input VAT, D-114a). Omitted = the item's tax rate; null = no tax on this line. */
    taxRateId: uuid.nullable().optional(),
  })
  .strict();
const additionalCost = z
  .object({
    kind: z.enum(ADDITIONAL_COST_KINDS),
    description: optText(200),
    amount: posMoneyStr, // ETB
    method: z.enum(ALLOCATION_METHODS).default('by_value'),
    payableToVendor: z.boolean().default(false),
    /** method 'manual' only: one ETB amount per purchase line, in line order; must add up to `amount` (D-93). */
    manualAmounts: z.array(moneyStr).max(MAX_LINES).optional(),
  })
  .strict();
const purchaseFields = {
  vendorId: uuid,
  storeId: uuid,
  purchaseDate: dateStr,
  dueDate: dateStr.nullable().optional(),
  vendorInvoiceNo: optText(60),
  currency: currency.optional(),
  exchangeRate: exchangeRateStr.optional(),
  orderId: uuid.nullable().optional(),
  note: optText(1000),
  lines: z.array(purchaseLine).min(1, 'Add at least one line').max(MAX_LINES),
  costs: z.array(additionalCost).max(20).optional(),
};
export const createPurchaseBody = z.object(purchaseFields).strict();
export const updatePurchaseBody = z.object(purchaseFields).partial().strict();
export const postPurchaseBody = z
  .object({
    payment: z
      .object({ amount: posMoneyStr, method: z.enum(PAYMENT_METHODS), reference: optText(100) })
      .strict()
      .optional(),
  })
  .strict()
  .default({});

// ---- Transfers ----
const transferLine = z.object({ itemId: uuid, qty: posQtyStr }).strict();
const transferFields = {
  fromStoreId: uuid,
  toStoreId: uuid,
  transferDate: dateStr,
  extraCost: moneyStr.optional(),
  extraCostNote: optText(200),
  note: optText(1000),
  lines: z.array(transferLine).min(1, 'Add at least one line').max(MAX_LINES),
};
export const createTransferBody = z.object(transferFields).strict();
export const updateTransferBody = z.object(transferFields).partial().strict();
export const receiveTransferBody = z.object({ receivedDate: dateStr }).strict();

// ---- Stock adjustments (incl. opening stock) ----
export const ADJUSTMENT_REASONS = ['count', 'damage', 'loss', 'expiry', 'opening', 'other'] as const;
const adjustmentLine = z
  .object({
    itemId: uuid,
    qtyDelta: signedQtyStr,
    unitCost: unitPriceStr.nullable().optional(), // required for increases
    batchId: uuid.nullable().optional(), // optional for decreases: take from this batch instead of FIFO
  })
  .strict();
const adjustmentFields = {
  storeId: uuid,
  adjustmentDate: dateStr,
  reason: z.enum(ADJUSTMENT_REASONS),
  note: optText(1000),
  lines: z.array(adjustmentLine).min(1, 'Add at least one line').max(MAX_LINES),
};
export const createAdjustmentBody = z.object(adjustmentFields).strict();
export const updateAdjustmentBody = z.object(adjustmentFields).partial().strict();

// ---- Purchase returns ----
const returnLine = z
  .object({
    itemId: uuid,
    qty: posQtyStr,
    /** Required unless purchaseLineId is given (then it defaults to the batch that line created). */
    batchId: uuid.nullable().optional(),
    purchaseLineId: uuid.nullable().optional(),
    /** Empty = default credit (D-94). */
    creditAmount: moneyStr.nullable().optional(),
  })
  .strict();
const returnFields = {
  vendorId: uuid,
  storeId: uuid,
  returnDate: dateStr,
  purchaseId: uuid.nullable().optional(),
  note: optText(1000),
  lines: z.array(returnLine).min(1, 'Add at least one line').max(MAX_LINES),
};
export const createPurchaseReturnBody = z.object(returnFields).strict();
export const updatePurchaseReturnBody = z.object(returnFields).partial().strict();

// ---- Settings -> Stock (D-92) ----
export const updateStockSettingsBody = z
  .object({
    backdateWindowDays: z.number().int().min(0).max(3650).optional(),
    periodLockedUntil: dateStr.nullable().optional(),
  })
  .strict();

// ---- Stock views ----
export const stockQuery = z.object({
  storeId: uuid.optional(),
  /** Only these items (comma separated, at most 100): the sales form shows stock left per line (D-146). */
  itemIds: z
    .string()
    .max(100 * 37)
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(uuid).min(1).max(100))
    .optional(),
  q: z.string().trim().max(100).optional(),
  includeZero: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const movementQuery = z.object({
  itemId: uuid.optional(),
  storeId: uuid.optional(),
  batchId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export type CreatePurchaseBody = z.infer<typeof createPurchaseBody>;
export type CreateTransferBody = z.infer<typeof createTransferBody>;
export type CreateAdjustmentBody = z.infer<typeof createAdjustmentBody>;
export type CreatePurchaseReturnBody = z.infer<typeof createPurchaseReturnBody>;
export type CreatePurchaseOrderBody = z.infer<typeof createPurchaseOrderBody>;

/** Cancelling a POSTED purchase / adjustment / purchase return: a reason is required (D-106). */
export const cancelPostedBody = z
  .object({ reason: z.string().trim().min(1, 'Give a reason').max(500) })
  .strict();
export type CancelPostedBody = z.infer<typeof cancelPostedBody>;
