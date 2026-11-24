// zod schemas for Phase 2 (catalog and parties), shared by the API and the web forms.
// Money and quantities travel as STRINGS (never JS numbers). The regexes match the database precision:
// money numeric(18,2), quantity numeric(18,3), conversion factor numeric(18,6), tax rate numeric(7,4).
import { z } from 'zod';
import { uuid, email } from './schemas';

/** Optional free text: trimmed; "" becomes null so a form can clear a field. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional();
const name = (max = 120) => z.string().trim().min(1, 'Required').max(max);

export const moneyStr = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, 'Use a number like 2100 or 2100.50');
export const qtyStr = z.string().regex(/^\d{1,15}(\.\d{1,3})?$/, 'Use a quantity like 40 or 12.5');
export const factorStr = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, 'Use a number like 12')
  .refine((s) => /[1-9]/.test(s), 'Must be more than 0');
export const ratePctStr = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Use a percentage like 15');
export const discountPctStr = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, 'Use a percentage like 10')
  .refine((s) => Number(s) <= 100, 'At most 100'); // comparing a 2-dp percentage, not money: Number is exact here
const termsDays = z.number().int().min(0).max(3650);
const currency = z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter code like ETB or USD');
const code = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[A-Za-z0-9_.-]+$/, 'Letters, digits, - _ . only');

/** List endpoints: optional text search, inactive rows hidden unless asked, simple paging. */
export const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

// ---- Stores ----
export const createStoreBody = z
  .object({
    code,
    name: name(),
    location: optText(200),
    responsibleUserId: uuid.nullable().optional(),
  })
  .strict();
export const updateStoreBody = createStoreBody
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .strict();

// ---- Units of measure ----
export const createUomBody = z.object({ code, name: name(60) }).strict();
export const updateUomBody = createUomBody.partial().strict();

// ---- Categories and attributes ----
export const createCategoryBody = z
  .object({
    name: name(),
    parentId: uuid.nullable().optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();
export const updateCategoryBody = createCategoryBody
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .strict();

export const ATTRIBUTE_TYPES = ['text', 'number', 'select', 'boolean', 'date'] as const;
const selectOptions = z.array(z.string().trim().min(1).max(100)).min(1).max(200);

export const createAttributeBody = z
  .object({
    name: name(80),
    dataType: z.enum(ATTRIBUTE_TYPES),
    options: selectOptions.optional(),
    isRequired: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
  })
  .strict()
  .refine((b) => (b.dataType === 'select') === (b.options !== undefined), {
    message: 'Options are required for "select" and not allowed for other types',
    path: ['options'],
  });
/** The data type cannot change after creation (existing values would no longer fit). */
export const updateAttributeBody = z
  .object({
    name: name(80).optional(),
    options: selectOptions.optional(),
    isRequired: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();

// ---- Tax rates (only usable when tenant.tax_enabled; rates are always entered by the tenant) ----
export const TAX_KINDS = ['vat', 'withholding', 'other'] as const;
export const createTaxRateBody = z
  .object({ kind: z.enum(TAX_KINDS), name: name(60), ratePct: ratePctStr })
  .strict();
export const updateTaxRateBody = createTaxRateBody
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .strict();
export const updateTaxSettingsBody = z
  .object({
    taxEnabled: z.boolean().optional(),
    /** D-123: we are a withholding agent (we withhold from vendors). */
    withholdingAgent: z.boolean().optional(),
    /** D-123: screens suggest a withholding receipt above this amount before VAT (goods). null = never. */
    withholdingGoodsThreshold: moneyStr.nullable().optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Nothing to change');

// ---- Items ----
/** Attribute values keyed by attribute id. Numbers and dates are strings; null removes the value. */
export const attributeValues = z.record(uuid, z.union([z.string().max(500), z.boolean(), z.null()]));
const conversions = z.array(z.object({ uomId: uuid, factor: factorStr }).strict()).max(20);
const reorder = z
  .array(z.object({ storeId: uuid, minQty: qtyStr, reorderQty: qtyStr.nullable().optional() }).strict())
  .max(500);
const groupPrices = z.array(z.object({ groupId: uuid, price: moneyStr }).strict()).max(500);

const itemFields = {
  sku: z.string().trim().min(1).max(60),
  name: name(200),
  description: optText(2000),
  categoryId: uuid,
  baseUomId: uuid,
  defaultSalePrice: moneyStr.optional(),
  taxRateId: uuid.nullable().optional(),
  barcode: optText(64),
  isActive: z.boolean().optional(),
  /** Create: the values to set. Update: merged into the existing values (null removes one). */
  attributes: attributeValues.optional(),
  /** When present, REPLACES the whole list. */
  conversions: conversions.optional(),
  reorder: reorder.optional(),
  groupPrices: groupPrices.optional(),
};
export const createItemBody = z.object(itemFields).strict();
export const updateItemBody = z.object(itemFields).partial().strict();

// ---- Parties ----
export const createVendorBody = z
  .object({
    name: name(200),
    address: optText(300),
    specialty: optText(200),
    contactPerson: optText(120),
    phone: optText(40),
    email: email
      .nullable()
      .optional()
      .or(z.literal('').transform(() => null)),
    tin: optText(30),
    defaultCurrency: currency.optional(),
    paymentTermsDays: termsDays.optional(),
    notes: optText(2000),
  })
  .strict();
export const updateVendorBody = createVendorBody
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .strict();

export const CUSTOMER_TYPES = ['wholesale', 'one_time'] as const;
export const createCustomerBody = z
  .object({
    name: name(200),
    customerType: z.enum(CUSTOMER_TYPES).optional(),
    groupId: uuid.nullable().optional(),
    address: optText(300),
    phone: optText(40),
    email: email
      .nullable()
      .optional()
      .or(z.literal('').transform(() => null)),
    tin: optText(30),
    notes: optText(2000),
    creditLimit: moneyStr.optional(),
    paymentTermsDays: termsDays.optional(),
    /** D-123: the customer withholds tax from us (screens suggest a withholding receipt). */
    withholdsTax: z.boolean().optional(),
  })
  .strict();
export const updateCustomerBody = createCustomerBody
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .strict();

export const createCustomerGroupBody = z
  .object({ name: name(80), discountPct: discountPctStr.optional() })
  .strict();
export const updateCustomerGroupBody = createCustomerGroupBody.partial().strict();

// ---- CSV import ----
export const IMPORT_KINDS = ['items', 'vendors', 'customers'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
export const importBody = z
  .object({
    /** The CSV file's text (UTF-8). About 2 MB at most; split larger files. */
    csv: z.string().min(1).max(2_000_000),
    /** true = check every row and report errors, write nothing. */
    dryRun: z.boolean().default(true),
  })
  .strict();

/** At most this many rows per import file (ESTIMATED limit). */
export const IMPORT_MAX_ROWS = 5000;

/** Allowed columns per kind (lower-case). Items also accept "attr:<attribute name>" columns. */
export const IMPORT_COLUMNS: Record<ImportKind, { required: string[]; optional: string[] }> = {
  items: {
    required: ['sku', 'name', 'category', 'base_unit'],
    optional: ['default_price', 'barcode', 'description'],
  },
  vendors: {
    required: ['name'],
    optional: [
      'address',
      'specialty',
      'contact_person',
      'phone',
      'email',
      'tin',
      'currency',
      'payment_terms_days',
      'notes',
    ],
  },
  customers: {
    required: ['name'],
    optional: [
      'type',
      'group',
      'address',
      'phone',
      'email',
      'tin',
      'notes',
      'credit_limit',
      'payment_terms_days',
    ],
  },
};
