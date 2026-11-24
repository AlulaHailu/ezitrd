// Vendors, customers and customer groups (Phase 2, step 4). Never hard-deleted (no DELETE grant):
// vendors and customers are deactivated; groups are renamed. Group PRICES are set on the item (items.ts).
import { sql, type TenantTx } from '@ezitrd/db';
import {
  createCustomerBody,
  createCustomerGroupBody,
  createVendorBody,
  listQuery,
  updateCustomerBody,
  updateCustomerGroupBody,
  updateVendorBody,
  uuid,
} from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, conflict, notFound, uniqueOr409 } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { defined, likePattern } from '../services/list';

const idParams = z.object({ id: uuid });
type VendorInput = z.infer<typeof updateVendorBody>;
type CustomerInput = z.infer<typeof updateCustomerBody>;

// ---------------- vendors ----------------
async function getVendor(trx: TenantTx, tenantId: string, id: string) {
  const v = await trx
    .selectFrom('vendor')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return v ?? null;
}

const presentVendor = (v: NonNullable<Awaited<ReturnType<typeof getVendor>>>) => ({
  id: v.id,
  name: v.name,
  address: v.address,
  specialty: v.specialty,
  contactPerson: v.contact_person,
  phone: v.phone,
  email: v.email,
  tin: v.tin,
  defaultCurrency: v.default_currency,
  paymentTermsDays: v.payment_terms_days,
  notes: v.notes,
  isActive: v.is_active,
  createdAt: v.created_at,
});

export const vendorColumns = (b: VendorInput) =>
  defined({
    name: b.name,
    address: b.address,
    specialty: b.specialty,
    contact_person: b.contactPerson,
    phone: b.phone,
    email: b.email,
    tin: b.tin,
    default_currency: b.defaultCurrency,
    payment_terms_days: b.paymentTermsDays,
    notes: b.notes,
    is_active: b.isActive,
  });

// ---------------- customers ----------------
async function getCustomer(trx: TenantTx, tenantId: string, id: string) {
  const c = await trx
    .selectFrom('customer as c')
    .leftJoin('customer_group as g', (j) =>
      j.onRef('g.id', '=', 'c.group_id').onRef('g.tenant_id', '=', 'c.tenant_id'),
    )
    .selectAll('c')
    .select('g.name as group_name')
    .where('c.tenant_id', '=', tenantId)
    .where('c.id', '=', id)
    .executeTakeFirst();
  return c ?? null;
}

const presentCustomer = (c: NonNullable<Awaited<ReturnType<typeof getCustomer>>>) => ({
  id: c.id,
  name: c.name,
  customerType: c.customer_type,
  group: c.group_id ? { id: c.group_id, name: c.group_name } : null,
  address: c.address,
  phone: c.phone,
  email: c.email,
  tin: c.tin,
  notes: c.notes,
  creditLimit: c.credit_limit,
  paymentTermsDays: c.payment_terms_days,
  withholdsTax: c.withholds_tax,
  isActive: c.is_active,
  createdAt: c.created_at,
});

export const customerColumns = (b: CustomerInput) =>
  defined({
    name: b.name,
    customer_type: b.customerType,
    group_id: b.groupId,
    address: b.address,
    phone: b.phone,
    email: b.email,
    tin: b.tin,
    notes: b.notes,
    credit_limit: b.creditLimit,
    payment_terms_days: b.paymentTermsDays,
    withholds_tax: b.withholdsTax,
    is_active: b.isActive,
  });

export async function assertGroup(trx: TenantTx, tenantId: string, groupId: string | null | undefined) {
  if (!groupId) return;
  const g = await trx
    .selectFrom('customer_group')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', groupId)
    .executeTakeFirst();
  if (!g) throw badRequest('Unknown customer group');
}

// ---------------- groups ----------------
const GROUP_CLASH = 'A group with this name already exists.';

/** The DB unique key is case-sensitive; "Wholesale" and "wholesale" as two groups would only confuse. */
async function assertGroupNameFree(trx: TenantTx, tenantId: string, name: string, exceptId?: string) {
  let q = trx
    .selectFrom('customer_group')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where(sql`lower(name)`, '=', name.toLowerCase());
  if (exceptId) q = q.where('id', '<>', exceptId);
  if (await q.executeTakeFirst()) throw conflict(GROUP_CLASH);
}

async function getGroup(trx: TenantTx, tenantId: string, id: string) {
  const g = await trx
    .selectFrom('customer_group')
    .select(['id', 'name', 'discount_pct'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return g ? { id: g.id, name: g.name, discountPct: g.discount_pct } : null;
}

/** Shared list logic: name search (plus phone/TIN), active only unless asked, paging. */
function listOf(table: 'vendor' | 'customer') {
  return async (trx: TenantTx, tenantId: string, query: z.infer<typeof listQuery>) => {
    let q = trx.selectFrom(table).select('id').where('tenant_id', '=', tenantId);
    if (query.includeInactive !== 'true') q = q.where('is_active', '=', true);
    if (query.q) {
      const p = likePattern(query.q);
      q = q.where((eb) =>
        eb.or([
          eb(sql`lower(name)`, 'like', p),
          eb(sql`lower(phone)`, 'like', p),
          eb(sql`lower(tin)`, 'like', p),
        ]),
      );
    }
    return q
      .orderBy(sql`lower(name)`)
      .orderBy('id')
      .limit(query.limit)
      .offset(query.offset)
      .execute();
  };
}

export const partyRoutes: RouteDef[] = [
  // ---- vendors ----
  route({
    method: 'GET',
    url: '/api/vendors',
    auth: 'user',
    permission: 'vendors.view',
    query: listQuery,
    async handler({ trx, tenant, query }) {
      const vendors = [];
      for (const { id } of await listOf('vendor')(trx, tenant.id, query))
        vendors.push(presentVendor((await getVendor(trx, tenant.id, id))!));
      return { vendors };
    },
  }),
  route({
    method: 'GET',
    url: '/api/vendors/:id',
    auth: 'user',
    permission: 'vendors.view',
    params: idParams,
    idOf: 'vendor',
    async handler({ trx, tenant, params }) {
      const v = await getVendor(trx, tenant.id, params.id);
      if (!v) throw notFound();
      return { vendor: presentVendor(v) };
    },
  }),
  route({
    method: 'POST',
    url: '/api/vendors',
    auth: 'user',
    permission: 'vendors.manage',
    body: createVendorBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const row = await trx
        .insertInto('vendor')
        .values({ ...vendorColumns(body), tenant_id: tenant.id, name: body.name })
        .returning('id')
        .executeTakeFirstOrThrow();
      const v = presentVendor((await getVendor(trx, tenant.id, row.id))!);
      await ctx.audit({ action: 'vendor.create', entityType: 'vendor', entityId: v.id, after: v });
      ctx.reply.code(201);
      return { vendor: v };
    },
  }),
  route({
    method: 'PATCH',
    url: '/api/vendors/:id',
    auth: 'user',
    permission: 'vendors.manage',
    params: idParams,
    body: updateVendorBody,
    idOf: 'vendor',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getVendor(trx, tenant.id, params.id);
      if (!before) throw notFound();
      const set = vendorColumns(body);
      if (Object.keys(set).length > 0)
        await trx
          .updateTable('vendor')
          .set(set)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      const after = presentVendor((await getVendor(trx, tenant.id, params.id))!);
      await ctx.audit({
        action: 'vendor.update',
        entityType: 'vendor',
        entityId: params.id,
        before: presentVendor(before),
        after,
      });
      return { vendor: after };
    },
  }),

  // ---- customers ----
  route({
    method: 'GET',
    url: '/api/customers',
    auth: 'user',
    permission: 'customers.view',
    query: listQuery,
    async handler({ trx, tenant, query }) {
      const customers = [];
      for (const { id } of await listOf('customer')(trx, tenant.id, query))
        customers.push(presentCustomer((await getCustomer(trx, tenant.id, id))!));
      return { customers };
    },
  }),
  route({
    method: 'GET',
    url: '/api/customers/:id',
    auth: 'user',
    permission: 'customers.view',
    params: idParams,
    idOf: 'customer',
    async handler({ trx, tenant, params }) {
      const c = await getCustomer(trx, tenant.id, params.id);
      if (!c) throw notFound();
      return { customer: presentCustomer(c) };
    },
  }),
  route({
    method: 'POST',
    url: '/api/customers',
    auth: 'user',
    permission: 'customers.manage',
    body: createCustomerBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      await assertGroup(trx, tenant.id, body.groupId);
      const row = await trx
        .insertInto('customer')
        .values({ ...customerColumns(body), tenant_id: tenant.id, name: body.name })
        .returning('id')
        .executeTakeFirstOrThrow();
      const c = presentCustomer((await getCustomer(trx, tenant.id, row.id))!);
      await ctx.audit({ action: 'customer.create', entityType: 'customer', entityId: c.id, after: c });
      ctx.reply.code(201);
      return { customer: c };
    },
  }),
  route({
    method: 'PATCH',
    url: '/api/customers/:id',
    auth: 'user',
    permission: 'customers.manage',
    params: idParams,
    body: updateCustomerBody,
    idOf: 'customer',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getCustomer(trx, tenant.id, params.id);
      if (!before) throw notFound();
      await assertGroup(trx, tenant.id, body.groupId);
      const set = customerColumns(body);
      if (Object.keys(set).length > 0)
        await trx
          .updateTable('customer')
          .set(set)
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', params.id)
          .execute();
      const after = presentCustomer((await getCustomer(trx, tenant.id, params.id))!);
      await ctx.audit({
        action: 'customer.update',
        entityType: 'customer',
        entityId: params.id,
        before: presentCustomer(before),
        after,
      });
      return { customer: after };
    },
  }),

  // ---- customer groups (read: anyone who sees customers or items, since prices are set on items) ----
  route({
    method: 'GET',
    url: '/api/customer-groups',
    auth: 'user',
    permission: 'customers.view',
    async handler({ trx, tenant }) {
      const rows = await trx
        .selectFrom('customer_group')
        .select(['id', 'name', 'discount_pct'])
        .where('tenant_id', '=', tenant.id)
        .orderBy('name')
        .execute();
      return { groups: rows.map((g) => ({ id: g.id, name: g.name, discountPct: g.discount_pct })) };
    },
  }),
  route({
    method: 'POST',
    url: '/api/customer-groups',
    auth: 'user',
    permission: 'customers.manage',
    body: createCustomerGroupBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      await assertGroupNameFree(trx, tenant.id, body.name);
      const row = await uniqueOr409(
        trx
          .insertInto('customer_group')
          .values({ tenant_id: tenant.id, name: body.name, discount_pct: body.discountPct ?? '0' })
          .returning('id')
          .executeTakeFirstOrThrow(),
        GROUP_CLASH,
      );
      const g = (await getGroup(trx, tenant.id, row.id))!;
      await ctx.audit({
        action: 'customer_group.create',
        entityType: 'customer_group',
        entityId: g.id,
        after: g,
      });
      ctx.reply.code(201);
      return { group: g };
    },
  }),
  route({
    method: 'PATCH',
    url: '/api/customer-groups/:id',
    auth: 'user',
    permission: 'customers.manage',
    params: idParams,
    body: updateCustomerGroupBody,
    idOf: 'customer_group',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getGroup(trx, tenant.id, params.id);
      if (!before) throw notFound();
      if (body.name) await assertGroupNameFree(trx, tenant.id, body.name, params.id);
      const set = defined({ name: body.name, discount_pct: body.discountPct });
      if (Object.keys(set).length > 0)
        await uniqueOr409(
          trx
            .updateTable('customer_group')
            .set(set)
            .where('tenant_id', '=', tenant.id)
            .where('id', '=', params.id)
            .execute(),
          GROUP_CLASH,
        );
      const after = (await getGroup(trx, tenant.id, params.id))!;
      await ctx.audit({
        action: 'customer_group.update',
        entityType: 'customer_group',
        entityId: params.id,
        before,
        after,
      });
      return { group: after };
    },
  }),
];
