// zod schemas for Phase 4 (selling and money), shared by the API and the web forms.
// Money and quantities travel as STRINGS (see stock.ts for the precision rules).
import { z } from 'zod';
import { discountPctStr, moneyStr } from './catalog';
import { uuid } from './schemas';
import { dateStr, docListQuery, PAYMENT_METHODS, posMoneyStr, posQtyStr } from './stock';

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional();

const MAX_LINES = 500;

// ---- Sales ----
export const SALE_PAYMENT_TYPES = ['cash', 'credit'] as const;

const saleLine = z
  .object({
    itemId: uuid,
    qty: posQtyStr,
    /** Omitted = the customer's price (group price, else the item's default price) (D-118). */
    unitPrice: moneyStr.optional(),
    /** Omitted = the customer group's discount when the default price is used, else 0 (D-118). */
    discountPct: discountPctStr.optional(),
    /** Tax on only. Omitted = the item's tax rate; null = no tax on this line. */
    taxRateId: uuid.nullable().optional(),
  })
  .strict();
const saleFields = {
  customerId: uuid,
  storeId: uuid,
  saleDate: dateStr,
  paymentType: z.enum(SALE_PAYMENT_TYPES),
  /** Credit sales only. Omitted = sale date + the customer's payment terms. */
  dueDate: dateStr.nullable().optional(),
  note: optText(1000),
  lines: z.array(saleLine).min(1, 'Add at least one line').max(MAX_LINES),
};
export const createSaleBody = z.object(saleFields).strict();
export const updateSaleBody = z.object(saleFields).partial().strict();
export const postSaleBody = z
  .object({
    /** Cash sale: optional (amount, if given, must equal the total). Credit sale: optional part payment. */
    payment: z
      .object({
        amount: posMoneyStr.optional(),
        method: z.enum(PAYMENT_METHODS),
        reference: optText(100),
      })
      .strict()
      .optional(),
    /** The user saw the credit-limit warning and goes ahead (block mode also needs sales.override_credit_limit). */
    confirmOverLimit: z.boolean().optional(),
  })
  .strict()
  .default({});

export type CreateSaleBody = z.infer<typeof createSaleBody>;

// ---- Sales returns (credit notes against one posted sale, D-113) ----
const salesReturnLine = z
  .object({
    saleLineId: uuid,
    qty: posQtyStr,
    /** true = back on the shelf; false = damaged (credited, no stock back). */
    restock: z.boolean().default(true),
  })
  .strict();
const salesReturnFields = {
  saleId: uuid,
  /** Omitted = the sale's store. */
  storeId: uuid.optional(),
  returnDate: dateStr,
  note: optText(1000),
  lines: z.array(salesReturnLine).min(1, 'Add at least one line').max(MAX_LINES),
};
export const createSalesReturnBody = z.object(salesReturnFields).strict();
export const updateSalesReturnBody = z.object(salesReturnFields).omit({ saleId: true }).partial().strict();
export type CreateSalesReturnBody = z.infer<typeof createSalesReturnBody>;

// ---- Payments (D-115, D-116) ----
export const PAYMENT_DIRECTIONS = ['in', 'out'] as const;
const allocation = z.object({ docId: uuid, amount: posMoneyStr }).strict();
export const recordPaymentBody = z
  .object({
    direction: z.enum(PAYMENT_DIRECTIONS),
    /** Customer (in) or vendor (out). */
    partyId: uuid,
    date: dateStr,
    amount: posMoneyStr,
    method: z.enum(PAYMENT_METHODS),
    reference: optText(100),
    note: optText(1000),
    allocations: z.array(allocation).max(MAX_LINES).default([]),
  })
  .strict();
export const allocatePaymentBody = z
  .object({ allocations: z.array(allocation).min(1, 'Allocate to at least one document').max(MAX_LINES) })
  .strict();
export const voidPaymentBody = z
  .object({ reason: z.string().trim().min(1, 'Give a reason').max(500) })
  .strict();
export const paymentListQuery = docListQuery.extend({
  direction: z.enum(PAYMENT_DIRECTIONS).optional(),
});
export type RecordPaymentBody = z.infer<typeof recordPaymentBody>;

// ---- Withholding receipts (D-123) ----
export const recordWithholdingBody = z
  .object({
    /** in: a customer withheld from our sale; out: we withheld from our vendor's purchase. */
    direction: z.enum(PAYMENT_DIRECTIONS),
    /** A posted sale (in) or purchase (out). */
    docId: uuid,
    date: dateStr,
    /** A tax rate of kind 'withholding'. */
    taxRateId: uuid,
    receiptNo: z.string().trim().min(1, 'Enter the receipt number').max(100),
    /** Omitted = amount before VAT x rate. */
    amount: posMoneyStr.optional(),
    note: optText(1000),
  })
  .strict();
export type RecordWithholdingBody = z.infer<typeof recordWithholdingBody>;

/** Tax summary period (D-114a, D-123). */
export const taxReportQuery = z
  .object({ from: dateStr, to: dateStr })
  .refine((q) => q.from <= q.to, { message: '"From" must be on or before "to"', path: ['to'] });

// ---- Receivables / payables ----
export const agingQuery = z.object({ asOf: dateStr.optional() });
export const statementQuery = z.object({ from: dateStr, to: dateStr });

/** Item ids for the customer price lookup on the sales form: comma separated, at most 100. */
export const priceQuery = z.object({
  itemIds: z
    .string()
    .max(100 * 37)
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(uuid).min(1).max(100)),
});

// ---- Settings -> Sales (D-41) ----
export const updateSalesSettingsBody = z.object({ blockOverCreditLimit: z.boolean() }).strict();
