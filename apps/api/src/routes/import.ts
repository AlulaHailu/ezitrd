// CSV import for items, vendors and customers (Phase 2, step 6).
// Rule (PROPOSED): every row is checked; errors are reported per line; the import is ALL OR NOTHING: if any row
// has an error, nothing is written. dryRun=true (the default) only checks. Import CREATES rows; it never
// updates existing ones (an existing SKU is an error). At most MAX_ROWS rows per file (ESTIMATED limit).
import { sql, type TenantTx } from '@ezitrd/db';
import {
  createCustomerBody,
  createItemBody,
  createVendorBody,
  CsvError,
  importBody,
  IMPORT_COLUMNS,
  IMPORT_MAX_ROWS,
  parseCsv,
  type CsvRow,
  type ImportKind,
} from '@ezitrd/shared';
import { z, type ZodType } from 'zod';
import { badRequest, HttpError } from '../http/errors';
import { route, type Ctx, type RouteDef } from '../http/route';
import { effectiveAttributes } from '../services/attributes';
import { saveItem } from './items';
import { assertGroup, customerColumns, vendorColumns } from './parties';

const MAX_ROWS = IMPORT_MAX_ROWS;

/** API field name -> CSV column name, so error messages use the words in the user's file. */
const FIELD_TO_COLUMN: Record<string, string> = {
  baseUomId: 'base_unit',
  categoryId: 'category',
  defaultSalePrice: 'default_price',
  contactPerson: 'contact_person',
  defaultCurrency: 'currency',
  paymentTermsDays: 'payment_terms_days',
  customerType: 'type',
  groupId: 'group',
  creditLimit: 'credit_limit',
};

export interface RowError {
  line: number;
  messages: string[];
}

function zodMessages(
  schema: ZodType,
  value: unknown,
): { ok: true; data: unknown } | { ok: false; messages: string[] } {
  const r = schema.safeParse(value);
  if (r.success) return { ok: true, data: r.data };
  const flat = z.flattenError(r.error);
  const msgs = [
    ...flat.formErrors,
    ...Object.entries(flat.fieldErrors).map(
      ([k, v]) => `${FIELD_TO_COLUMN[k] ?? k}: ${(v as string[]).join(', ')}`,
    ),
  ];
  return { ok: false, messages: msgs };
}

const blankToUndef = (s: string | undefined) => (s === undefined || s === '' ? undefined : s);

function termsDays(s: string | undefined): number | undefined | 'bad' {
  if (!s) return undefined;
  return /^\d{1,4}$/.test(s) ? Number(s) : 'bad';
}

/** Lookups loaded once per import. */
async function itemLookups(trx: TenantTx, tenantId: string) {
  const cats = await trx
    .selectFrom('category')
    .select(['id', 'parent_id', 'name', 'is_active'])
    .where('tenant_id', '=', tenantId)
    .execute();
  const byId = new Map(cats.map((c) => [c.id, c]));
  const pathOf = (id: string): string => {
    const parts: string[] = [];
    let cur = byId.get(id);
    while (cur) {
      parts.unshift(cur.name.toLowerCase());
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    return parts.join(' > ');
  };
  const byPath = new Map<string, string>();
  const byLeaf = new Map<string, string[]>();
  for (const c of cats) {
    byPath.set(pathOf(c.id), c.id);
    const k = c.name.toLowerCase();
    byLeaf.set(k, [...(byLeaf.get(k) ?? []), c.id]);
  }
  const units = await trx
    .selectFrom('unit_of_measure')
    .select(['id', 'code'])
    .where('tenant_id', '=', tenantId)
    .execute();
  return {
    byPath,
    byLeaf,
    unitByCode: new Map(units.map((u) => [u.code.toLowerCase(), u.id])),
    attrCache: new Map<string, Awaited<ReturnType<typeof effectiveAttributes>>>(),
  };
}

/** "Electronics > Mobile > Screen" (full path, any spacing) or just "Screen" when that name is unique. */
function resolveCategory(l: Awaited<ReturnType<typeof itemLookups>>, text: string): string | string[] {
  const norm = text
    .split('>')
    .map((p) => p.trim().toLowerCase())
    .join(' > ');
  const exact = l.byPath.get(norm);
  if (exact) return exact;
  if (!text.includes('>')) {
    const leaf = l.byLeaf.get(norm) ?? [];
    if (leaf.length === 1) return leaf[0]!;
    if (leaf.length > 1)
      return [
        `category: "${text}" matches ${leaf.length} categories; write the full path like "Electronics > Mobile > Screen"`,
      ];
  }
  return [`category: "${text}" not found`];
}

async function importRow(
  ctx: Ctx,
  kind: ImportKind,
  row: CsvRow,
  lookups: Awaited<ReturnType<typeof itemLookups>> | null,
): Promise<string[]> {
  const { trx, tenant } = ctx;
  const c = row.cells;
  const messages: string[] = [];

  if (kind === 'items') {
    const l = lookups!;
    const cat = c.category ? resolveCategory(l, c.category) : ['category: required'];
    const uom = c.base_unit ? l.unitByCode.get(c.base_unit.toLowerCase()) : undefined;
    if (Array.isArray(cat)) messages.push(...cat);
    if (c.base_unit && !uom) messages.push(`base_unit: "${c.base_unit}" is not a unit code`);
    const attributes: Record<string, string> = {};
    if (typeof cat === 'string') {
      if (!l.attrCache.has(cat)) l.attrCache.set(cat, await effectiveAttributes(trx, tenant.id, cat));
      const defs = l.attrCache.get(cat)!;
      for (const [col, val] of Object.entries(c)) {
        if (!col.startsWith('attr:') || val === '') continue;
        const name = col.slice(5).trim();
        const def = defs.find((d) => d.name.toLowerCase() === name);
        if (!def) messages.push(`${col}: this category has no attribute "${name}"`);
        else attributes[def.id] = val;
      }
    }
    const parsed = zodMessages(createItemBody, {
      sku: c.sku,
      name: c.name,
      categoryId: typeof cat === 'string' ? cat : '00000000-0000-4000-8000-000000000000',
      baseUomId: uom ?? '00000000-0000-4000-8000-000000000000',
      defaultSalePrice: blankToUndef(c.default_price),
      barcode: blankToUndef(c.barcode),
      description: blankToUndef(c.description),
      attributes,
    });
    if (!parsed.ok) return [...messages, ...parsed.messages];
    if (messages.length > 0) return messages;
    const id = await saveItem(trx, tenant.id, parsed.data as z.infer<typeof createItemBody>, null);
    await ctx.audit({
      action: 'item.create',
      entityType: 'item',
      entityId: id,
      after: { source: 'csv_import', line: row.line, sku: c.sku, name: c.name },
    });
    return [];
  }

  const terms = termsDays(c.payment_terms_days);
  if (terms === 'bad') messages.push('payment_terms_days: use a whole number of days');

  if (kind === 'vendors') {
    const parsed = zodMessages(createVendorBody, {
      name: c.name,
      address: blankToUndef(c.address),
      specialty: blankToUndef(c.specialty),
      contactPerson: blankToUndef(c.contact_person),
      phone: blankToUndef(c.phone),
      email: blankToUndef(c.email),
      tin: blankToUndef(c.tin),
      defaultCurrency: blankToUndef(c.currency?.toUpperCase()),
      paymentTermsDays: terms === 'bad' ? undefined : terms,
      notes: blankToUndef(c.notes),
    });
    if (!parsed.ok) return [...messages, ...parsed.messages];
    if (messages.length > 0) return messages;
    const body = parsed.data as z.infer<typeof createVendorBody>;
    const r = await trx
      .insertInto('vendor')
      .values({ ...vendorColumns(body), tenant_id: tenant.id, name: body.name })
      .returning('id')
      .executeTakeFirstOrThrow();
    await ctx.audit({
      action: 'vendor.create',
      entityType: 'vendor',
      entityId: r.id,
      after: { source: 'csv_import', line: row.line, name: body.name },
    });
    return [];
  }

  // customers
  let groupId: string | undefined;
  if (c.group) {
    const g = await trx
      .selectFrom('customer_group')
      .select('id')
      .where('tenant_id', '=', tenant.id)
      .where(sql`lower(name)`, '=', c.group.toLowerCase())
      .executeTakeFirst();
    if (!g) messages.push(`group: "${c.group}" not found`);
    groupId = g?.id;
  }
  const type = c.type ? c.type.toLowerCase().replace(/[\s-]+/g, '_') : undefined;
  const parsed = zodMessages(createCustomerBody, {
    name: c.name,
    customerType: type,
    groupId,
    address: blankToUndef(c.address),
    phone: blankToUndef(c.phone),
    email: blankToUndef(c.email),
    tin: blankToUndef(c.tin),
    notes: blankToUndef(c.notes),
    creditLimit: blankToUndef(c.credit_limit),
    paymentTermsDays: terms === 'bad' ? undefined : terms,
  });
  if (!parsed.ok) return [...messages, ...parsed.messages];
  if (messages.length > 0) return messages;
  const body = parsed.data as z.infer<typeof createCustomerBody>;
  await assertGroup(trx, tenant.id, body.groupId);
  const r = await trx
    .insertInto('customer')
    .values({ ...customerColumns(body), tenant_id: tenant.id, name: body.name })
    .returning('id')
    .executeTakeFirstOrThrow();
  await ctx.audit({
    action: 'customer.create',
    entityType: 'customer',
    entityId: r.id,
    after: { source: 'csv_import', line: row.line, name: body.name },
  });
  return [];
}

function importRoute(
  kind: ImportKind,
  permission: 'items.manage' | 'vendors.manage' | 'customers.manage',
): RouteDef {
  return route({
    method: 'POST',
    url: `/api/import/${kind}`,
    auth: 'user',
    permission,
    body: importBody,
    async handler(ctx) {
      const { trx, body } = ctx;
      let table;
      try {
        table = parseCsv(body.csv);
      } catch (e) {
        if (e instanceof CsvError) throw badRequest(`The file could not be read: ${e.message}`);
        throw e;
      }
      const spec = IMPORT_COLUMNS[kind];
      const known = new Set([...spec.required, ...spec.optional]);
      const unknown = table.headers.filter(
        (h) => !known.has(h) && !(kind === 'items' && h.startsWith('attr:')),
      );
      const absent = spec.required.filter((h) => !table.headers.includes(h));
      if (unknown.length || absent.length)
        throw badRequest(
          [
            absent.length ? `Missing column(s): ${absent.join(', ')}.` : '',
            unknown.length ? `Unknown column(s): ${unknown.join(', ')}.` : '',
            `Allowed: ${[...spec.required, ...spec.optional].join(', ')}${kind === 'items' ? ', attr:<attribute name>' : ''}.`,
          ]
            .filter(Boolean)
            .join(' '),
        );
      if (table.rows.length === 0) throw badRequest('The file has a header but no rows.');
      if (table.rows.length > MAX_ROWS)
        throw badRequest(`At most ${MAX_ROWS} rows per file. This file has ${table.rows.length}; split it.`);

      const lookups = kind === 'items' ? await itemLookups(trx, ctx.tenant.id) : null;
      const errors: RowError[] = [];
      // One savepoint around the whole import (undone on dry run or any error) and one per row, so a failing
      // row's SQL error does not abort the transaction and the next rows are still checked.
      await sql`SAVEPOINT import_all`.execute(trx);
      for (const row of table.rows) {
        await sql`SAVEPOINT import_row`.execute(trx);
        let messages: string[];
        try {
          messages = await importRow(ctx, kind, row, lookups);
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          messages = [e.message];
        }
        if (messages.length > 0) {
          errors.push({ line: row.line, messages });
          await sql`ROLLBACK TO SAVEPOINT import_row`.execute(trx);
        } else await sql`RELEASE SAVEPOINT import_row`.execute(trx);
      }
      const commit = !body.dryRun && errors.length === 0;
      if (commit) {
        await sql`RELEASE SAVEPOINT import_all`.execute(trx);
        await ctx.audit({ action: `import.${kind}`, after: { rows: table.rows.length } });
      } else await sql`ROLLBACK TO SAVEPOINT import_all`.execute(trx);
      if (!body.dryRun && errors.length > 0) ctx.reply.code(422);
      return {
        dryRun: body.dryRun,
        rowCount: table.rows.length,
        valid: errors.length === 0,
        imported: commit ? table.rows.length : 0,
        errors,
      };
    },
  });
}

export const importRoutes: RouteDef[] = [
  importRoute('items', 'items.manage'),
  importRoute('vendors', 'vendors.manage'),
  importRoute('customers', 'customers.manage'),
];
