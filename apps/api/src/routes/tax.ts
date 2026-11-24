// Tax rates and the tax on/off switch (Phase 2, step 5; D-42). Tax is OFF by default. When off, the API returns
// no rates and refuses new ones, so the UI shows nothing about tax. Rates are ALWAYS entered by the tenant;
// nothing here knows any real rate. Rates are deactivated, not deleted (items and, later, documents refer to them).
import type { TenantTx } from '@ezitrd/db';
import { createTaxRateBody, updateTaxRateBody, updateTaxSettingsBody, uuid } from '@ezitrd/shared';
import { z } from 'zod';
import { badRequest, notFound, uniqueOr409 } from '../http/errors';
import { route, type RouteDef } from '../http/route';
import { defined } from '../services/list';
import { taxEnabled } from './items';

const idParams = z.object({ id: uuid });
const NAME_CLASH = 'A tax with this name already exists.';

async function getRate(trx: TenantTx, tenantId: string, id: string) {
  const r = await trx
    .selectFrom('tax_rate')
    .select(['id', 'kind', 'name', 'rate_pct', 'is_active'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return r ? { id: r.id, kind: r.kind, name: r.name, ratePct: r.rate_pct, isActive: r.is_active } : null;
}

/** D-123 settings: we withhold from vendors; suggest a receipt above this amount before VAT (null = never). */
async function withholdingSettings(trx: TenantTx, tenantId: string) {
  const t = await trx
    .selectFrom('tenant')
    .select(['withholding_agent', 'withholding_goods_threshold'])
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  return { withholdingAgent: t.withholding_agent, withholdingGoodsThreshold: t.withholding_goods_threshold };
}

async function requireTaxOn(trx: TenantTx, tenantId: string) {
  if (!(await taxEnabled(trx, tenantId))) throw badRequest('Taxes are turned off in Settings.');
}

export const taxRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/tax-rates',
    auth: 'user',
    permission: 'items.view',
    async handler({ trx, tenant }) {
      const enabled = await taxEnabled(trx, tenant.id);
      if (!enabled) return { taxEnabled: false, rates: [] };
      const rows = await trx
        .selectFrom('tax_rate')
        .select(['id', 'kind', 'name', 'rate_pct', 'is_active'])
        .where('tenant_id', '=', tenant.id)
        .orderBy('kind')
        .orderBy('name')
        .execute();
      const w = await withholdingSettings(trx, tenant.id);
      return {
        taxEnabled: true,
        ...w,
        rates: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          name: r.name,
          ratePct: r.rate_pct,
          isActive: r.is_active,
        })),
      };
    },
  }),

  route({
    method: 'POST',
    url: '/api/tax-rates',
    auth: 'user',
    permission: 'settings.manage',
    body: createTaxRateBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      await requireTaxOn(trx, tenant.id);
      const row = await uniqueOr409(
        trx
          .insertInto('tax_rate')
          .values({ tenant_id: tenant.id, kind: body.kind, name: body.name, rate_pct: body.ratePct })
          .returning('id')
          .executeTakeFirstOrThrow(),
        NAME_CLASH,
      );
      const rate = (await getRate(trx, tenant.id, row.id))!;
      await ctx.audit({ action: 'tax_rate.create', entityType: 'tax_rate', entityId: rate.id, after: rate });
      ctx.reply.code(201);
      return { rate };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/tax-rates/:id',
    auth: 'user',
    permission: 'settings.manage',
    params: idParams,
    body: updateTaxRateBody,
    idOf: 'tax_rate',
    async handler(ctx) {
      const { trx, tenant, params, body } = ctx;
      const before = await getRate(trx, tenant.id, params.id);
      if (!before) throw notFound();
      await requireTaxOn(trx, tenant.id);
      const set = defined({
        kind: body.kind,
        name: body.name,
        rate_pct: body.ratePct,
        is_active: body.isActive,
      });
      if (Object.keys(set).length > 0)
        await uniqueOr409(
          trx
            .updateTable('tax_rate')
            .set(set)
            .where('tenant_id', '=', tenant.id)
            .where('id', '=', params.id)
            .execute(),
          NAME_CLASH,
        );
      const after = (await getRate(trx, tenant.id, params.id))!;
      await ctx.audit({
        action: 'tax_rate.update',
        entityType: 'tax_rate',
        entityId: params.id,
        before,
        after,
      });
      return { rate: after };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/settings/tax',
    auth: 'user',
    permission: 'settings.manage',
    body: updateTaxSettingsBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const before = {
        taxEnabled: await taxEnabled(trx, tenant.id),
        ...(await withholdingSettings(trx, tenant.id)),
      };
      // Turning tax off keeps the rates and each item's tax rate; they are simply ignored until it is on again.
      const set = defined({
        tax_enabled: body.taxEnabled,
        withholding_agent: body.withholdingAgent,
        withholding_goods_threshold: body.withholdingGoodsThreshold,
      });
      await trx.updateTable('tenant').set(set).where('id', '=', tenant.id).execute();
      const after = {
        taxEnabled: await taxEnabled(trx, tenant.id),
        ...(await withholdingSettings(trx, tenant.id)),
      };
      await ctx.audit({
        action: 'settings.tax_update',
        entityType: 'tenant',
        entityId: tenant.id,
        before,
        after,
      });
      return after;
    },
  }),
];
