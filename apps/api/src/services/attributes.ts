// Category tree and attribute inheritance (D-20, docs/03 §3).
// An item's attribute set = the definitions on its category AND on every ancestor category.
// Attribute names must be unique along any root-to-leaf path, so an item never sees two attributes with the
// same name (PROPOSED rule, enforced here on create, rename and category move).
import { sql, type TenantTx } from '@ezitrd/db';
import { badRequest, conflict } from '../http/errors';

export interface EffectiveAttribute {
  id: string;
  name: string;
  dataType: 'text' | 'number' | 'select' | 'boolean' | 'date';
  options: string[] | null;
  isRequired: boolean;
  sortOrder: number;
  definedIn: { id: string; name: string };
}

/** Categories from `categoryId` up to the root, nearest first (depth 0 = the category itself). */
export async function ancestorChain(
  trx: TenantTx,
  tenantId: string,
  categoryId: string,
): Promise<{ id: string; name: string; depth: number }[]> {
  const { rows } = await sql<{ id: string; name: string; depth: number }>`
    WITH RECURSIVE chain AS (
      SELECT id, parent_id, name, 0 AS depth FROM category WHERE tenant_id = ${tenantId} AND id = ${categoryId}
      UNION ALL
      SELECT c.id, c.parent_id, c.name, chain.depth + 1
      FROM category c JOIN chain ON c.id = chain.parent_id AND c.tenant_id = ${tenantId}
    )
    SELECT id, name, depth FROM chain ORDER BY depth`.execute(trx);
  return rows;
}

/** The category and all its descendants. */
export async function subtreeIds(trx: TenantTx, tenantId: string, categoryId: string): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    WITH RECURSIVE sub AS (
      SELECT id FROM category WHERE tenant_id = ${tenantId} AND id = ${categoryId}
      UNION ALL
      SELECT c.id FROM category c JOIN sub ON c.parent_id = sub.id AND c.tenant_id = ${tenantId}
    )
    SELECT id FROM sub`.execute(trx);
  return rows.map((r) => r.id);
}

/** Attributes an item in `categoryId` has: inherited ones first (root down), then by sort order and name. */
export async function effectiveAttributes(
  trx: TenantTx,
  tenantId: string,
  categoryId: string,
): Promise<EffectiveAttribute[]> {
  const { rows } = await sql<{
    id: string;
    name: string;
    data_type: EffectiveAttribute['dataType'];
    options: string[] | null;
    is_required: boolean;
    sort_order: number;
    category_id: string;
    category_name: string;
  }>`
    WITH RECURSIVE chain AS (
      SELECT id, parent_id, name, 0 AS depth FROM category WHERE tenant_id = ${tenantId} AND id = ${categoryId}
      UNION ALL
      SELECT c.id, c.parent_id, c.name, chain.depth + 1
      FROM category c JOIN chain ON c.id = chain.parent_id AND c.tenant_id = ${tenantId}
    )
    SELECT ad.id, ad.name, ad.data_type, ad.options, ad.is_required, ad.sort_order,
           chain.id AS category_id, chain.name AS category_name
    FROM attribute_definition ad
    JOIN chain ON ad.category_id = chain.id AND ad.tenant_id = ${tenantId}
    ORDER BY chain.depth DESC, ad.sort_order, lower(ad.name)`.execute(trx);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    dataType: r.data_type,
    options: r.options,
    isRequired: r.is_required,
    sortOrder: r.sort_order,
    definedIn: { id: r.category_id, name: r.category_name },
  }));
}

/** Lower-cased attribute names defined on any of the given categories (excluding one attribute id). */
async function namesOn(trx: TenantTx, tenantId: string, categoryIds: string[], exceptId?: string) {
  if (categoryIds.length === 0) return new Set<string>();
  let q = trx
    .selectFrom('attribute_definition')
    .select('name')
    .where('tenant_id', '=', tenantId)
    .where('category_id', 'in', categoryIds);
  if (exceptId) q = q.where('id', '<>', exceptId);
  return new Set((await q.execute()).map((r) => r.name.toLowerCase()));
}

/** Throws 409 if `name` already exists above, on, or below `categoryId`. */
export async function assertAttributeNameFree(
  trx: TenantTx,
  tenantId: string,
  categoryId: string,
  name: string,
  exceptId?: string,
): Promise<void> {
  const above = (await ancestorChain(trx, tenantId, categoryId)).map((c) => c.id);
  const below = await subtreeIds(trx, tenantId, categoryId);
  const taken = await namesOn(trx, tenantId, [...new Set([...above, ...below])], exceptId);
  if (taken.has(name.toLowerCase()))
    throw conflict(
      `An attribute called "${name}" already exists in this category, a parent category or a sub-category.`,
    );
}

/** Before moving category `categoryId` under `newParentId`: no attribute name may then appear twice on a path. */
export async function assertMoveKeepsNamesUnique(
  trx: TenantTx,
  tenantId: string,
  categoryId: string,
  newParentId: string,
): Promise<void> {
  const subtree = await subtreeIds(trx, tenantId, categoryId);
  if (subtree.includes(newParentId))
    throw badRequest('A category cannot be moved under its own sub-category.');
  const above = (await ancestorChain(trx, tenantId, newParentId)).map((c) => c.id);
  const mine = await namesOn(trx, tenantId, subtree);
  const theirs = await namesOn(trx, tenantId, above);
  const clash = [...mine].filter((n) => theirs.has(n));
  if (clash.length > 0)
    throw conflict(
      `Cannot move: the new parent already has attribute(s) with the same name: ${clash.join(', ')}.`,
    );
}

export type StoredValue = {
  value_text: string | null;
  value_number: string | null;
  value_bool: boolean | null;
  value_date: string | null;
};

const NUMBER_RE = /^-?\d{1,14}(\.\d{1,4})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Converts one incoming value to the stored columns, or returns an error message. Empty string = no value. */
export function toStored(
  def: EffectiveAttribute,
  v: string | boolean,
): { ok: true; value: StoredValue | null } | { ok: false; error: string } {
  const empty: StoredValue = { value_text: null, value_number: null, value_bool: null, value_date: null };
  if (typeof v === 'string' && v.trim() === '') return { ok: true, value: null };
  switch (def.dataType) {
    case 'text':
      if (typeof v !== 'string') return { ok: false, error: `${def.name}: expected text` };
      return { ok: true, value: { ...empty, value_text: v.trim() } };
    case 'select': {
      if (typeof v !== 'string') return { ok: false, error: `${def.name}: expected one of the options` };
      const match = (def.options ?? []).find((o) => o.toLowerCase() === v.trim().toLowerCase());
      if (!match)
        return { ok: false, error: `${def.name}: "${v}" is not one of ${(def.options ?? []).join(', ')}` };
      return { ok: true, value: { ...empty, value_text: match } };
    }
    case 'number':
      if (typeof v !== 'string' || !NUMBER_RE.test(v.trim()))
        return { ok: false, error: `${def.name}: expected a number like 6.1` };
      return { ok: true, value: { ...empty, value_number: v.trim() } };
    case 'boolean': {
      if (typeof v === 'boolean') return { ok: true, value: { ...empty, value_bool: v } };
      const s = v.trim().toLowerCase();
      if (['yes', 'true', '1'].includes(s)) return { ok: true, value: { ...empty, value_bool: true } };
      if (['no', 'false', '0'].includes(s)) return { ok: true, value: { ...empty, value_bool: false } };
      return { ok: false, error: `${def.name}: expected yes or no` };
    }
    case 'date':
      if (typeof v !== 'string' || !isRealDate(v.trim()))
        return { ok: false, error: `${def.name}: expected a date as YYYY-MM-DD` };
      return { ok: true, value: { ...empty, value_date: v.trim() } };
  }
}

/** The stored value as it travels over the wire: strings for text/select/number/date, boolean for boolean. */
export function fromStored(def: EffectiveAttribute, s: StoredValue): string | boolean | null {
  switch (def.dataType) {
    case 'text':
    case 'select':
      return s.value_text;
    case 'number': // numeric(18,4) comes back as "6.1000": show "6.1"
      return s.value_number?.includes('.') ? s.value_number.replace(/\.?0+$/, '') : s.value_number;
    case 'boolean':
      return s.value_bool;
    case 'date':
      return s.value_date;
  }
}
