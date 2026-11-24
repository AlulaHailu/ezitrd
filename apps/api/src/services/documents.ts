// Helpers shared by the document routes (Phase 3 purchasing and stock, Phase 4 sales and payments).
import { sql, type TenantTx } from '@ezitrd/db';
import type { EngineCtx } from '@ezitrd/stock-engine';
import { badRequest, conflict, notFound } from '../http/errors';
import type { Ctx, CurrentUser } from '../http/route';

/** The engine runs inside the request's transaction, as the signed-in user, for the Host tenant. */
export function engineCtx(ctx: Ctx<unknown, unknown, unknown>): EngineCtx {
  return { trx: ctx.trx, tenantId: ctx.tenant.id, userId: ctx.user?.id ?? null, ip: ctx.ip };
}

/** D-100: cost, landed cost, batch cost and stock value are shown only with reports.cost_margin. */
export function canSeeCost(user: CurrentUser | null): boolean {
  return user?.permissions.has('reports.cost_margin') ?? false;
}

type RefTable =
  'vendor' | 'store' | 'item' | 'purchase_order' | 'purchase' | 'batch' | 'customer' | 'tax_rate' | 'sale';
const REF_LABEL: Record<RefTable, string> = {
  vendor: 'vendor',
  customer: 'customer',
  tax_rate: 'tax rate',
  sale: 'sale',
  store: 'store',
  item: 'item',
  purchase_order: 'purchase order',
  purchase: 'purchase',
  batch: 'batch',
};

/**
 * Every id in a request body must be a row of THIS tenant (docs/05 §8.3). Unknown ids and other tenants' ids
 * get the same 400. `activeOnly` refuses deactivated vendors / stores / items on new documents.
 */
export async function assertRefs(
  trx: TenantTx,
  tenantId: string,
  table: RefTable,
  ids: (string | null | undefined)[],
  opts: { activeOnly?: boolean } = {},
): Promise<void> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (want.length === 0) return;
  let q = trx
    .selectFrom(table)
    .select('id')
    .where('tenant_id', '=', tenantId) // defence in depth: RLS already limits to this tenant
    .where('id', 'in', want);
  if (
    opts.activeOnly &&
    (table === 'vendor' ||
      table === 'store' ||
      table === 'item' ||
      table === 'customer' ||
      table === 'tax_rate')
  )
    q = q.where('is_active', '=', true);
  const found = new Set((await q.execute()).map((r) => r.id));
  const missing = want.filter((id) => !found.has(id));
  if (missing.length > 0)
    throw badRequest(`Unknown or inactive ${REF_LABEL[table]}`, { field: table, ids: missing });
}

/** Lock a document row and check it is still a draft. 404 when it is not this tenant's. */
export async function lockDraft(
  trx: TenantTx,
  table:
    | 'purchase_order'
    | 'purchase'
    | 'transfer'
    | 'stock_adjustment'
    | 'purchase_return'
    | 'sale'
    | 'sales_return',
  tenantId: string,
  id: string,
  editable: readonly string[] = ['draft'],
): Promise<{ status: string }> {
  const row = await trx
    .selectFrom(table)
    .select('status')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw notFound();
  if (!editable.includes(row.status))
    throw conflict(`Only a ${editable.join(' or ')} document can be changed.`);
  return row;
}

/** Per-tenant document number, e.g. PO-0042 / TRF-0007 (for documents numbered when the draft is made). */
export async function nextDocNumber(trx: TenantTx, docType: 'PO' | 'TRF'): Promise<string> {
  const { rows } = await sql<{ n: string }>`SELECT next_doc_number(${docType}) AS n`.execute(trx);
  return rows[0]!.n;
}

/** Tenant-local today 'YYYY-MM-DD'. */
export async function tenantToday(trx: TenantTx, tenantId: string): Promise<string> {
  const { rows } = await sql<{ today: string }>`
    SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM tenant WHERE id = ${tenantId}`.execute(
    trx,
  );
  return rows[0]!.today;
}

/** Names for ids, for presenting documents. */
export async function namesOf(
  trx: TenantTx,
  tenantId: string,
  table: 'vendor' | 'store' | 'customer',
  ids: (string | null)[],
): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (want.length === 0) return new Map();
  const rows = await trx
    .selectFrom(table)
    .select(['id', 'name'])
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', want)
    .execute();
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function itemsOf(
  trx: TenantTx,
  tenantId: string,
  ids: string[],
): Promise<Map<string, { sku: string; name: string }>> {
  const want = [...new Set(ids)];
  if (want.length === 0) return new Map();
  const rows = await trx
    .selectFrom('item')
    .select(['id', 'sku', 'name'])
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', want)
    .execute();
  return new Map(rows.map((r) => [r.id, { sku: r.sku, name: r.name }]));
}

/** Who cancelled a POSTED document, when and why (D-106). null while not cancelled, and for discarded drafts. */
export async function cancellationOf(
  trx: TenantTx,
  tenantId: string,
  row: { cancelled_at: Date | null; cancelled_by: string | null; cancel_reason: string | null },
): Promise<{ at: Date; by: string; reason: string } | null> {
  if (!row.cancelled_at) return null;
  const u = row.cancelled_by
    ? await trx
        .selectFrom('app_user')
        .select('full_name')
        .where('tenant_id', '=', tenantId)
        .where('id', '=', row.cancelled_by)
        .executeTakeFirst()
    : undefined;
  return { at: row.cancelled_at, by: u?.full_name ?? '', reason: row.cancel_reason ?? '' };
}
