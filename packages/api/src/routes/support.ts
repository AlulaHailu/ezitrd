// Settings -> Support access (D-153 step 7, plan §3.9). The business's Admin lets EziTrd support see the data for
// 24 hours (read-only), can end it at any time, and sees every page support opened. The console can open a business
// only while a grant here is open (platform/admin/support.ts checks it; route.ts checks it again on every request).
import { sql } from '@ezitrd/db';
import { z } from 'zod';
import { route, type RouteDef } from '../http/route';
import type { TenantTx } from '@ezitrd/db';

const GRANT_HOURS = 24;
const LOG_ROWS = 200;

const grantBody = z.object({ reason: z.string().trim().max(500).optional() });

/** The open grant, if any (not ended, not past its 24 h). */
export async function openSupportGrant(trx: TenantTx, tenantId: string) {
  return trx
    .selectFrom('support_grant as g')
    .leftJoin('app_user as u', (j) =>
      j.onRef('u.id', '=', 'g.granted_by').onRef('u.tenant_id', '=', 'g.tenant_id'),
    )
    .select(['g.id', 'g.reason', 'g.granted_at', 'g.until', 'u.full_name as granted_by_name'])
    .where('g.tenant_id', '=', tenantId)
    .where('g.ended_at', 'is', null)
    .where('g.until', '>', sql<Date>`now()`)
    .executeTakeFirst();
}

export const supportRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/settings/support-access',
    auth: 'user',
    permission: 'settings.manage',
    async handler({ trx, tenant }) {
      const g = await openSupportGrant(trx, tenant.id);
      const log = await trx
        .selectFrom('support_access_log')
        .select(['staff_name', 'path', 'created_at'])
        .where('tenant_id', '=', tenant.id)
        .orderBy('created_at', 'desc')
        .limit(LOG_ROWS)
        .execute();
      return {
        grant: g
          ? {
              id: g.id,
              reason: g.reason,
              grantedAt: g.granted_at,
              until: g.until,
              grantedBy: g.granted_by_name,
            }
          : null,
        log: log.map((r) => ({ staffName: r.staff_name, path: r.path, at: r.created_at })),
      };
    },
  }),

  route({
    method: 'POST',
    url: '/api/settings/support-access',
    auth: 'user',
    permission: 'settings.manage',
    allowWhenReadOnly: true, // a read-only business may need help most of all
    body: grantBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const open = await openSupportGrant(trx, tenant.id);
      if (open) {
        // Already open: keep it (the 24 h are not stretched by pressing again).
        ctx.status(201);
        return { id: open.id, until: open.until, reason: open.reason };
      }
      // An old grant that ran out is not "open" but still has no ended_at: close it first (one open row per business).
      await trx
        .updateTable('support_grant')
        .set({ ended_at: sql<Date>`until` })
        .where('tenant_id', '=', tenant.id)
        .where('ended_at', 'is', null)
        .execute();
      const reason = body.reason ? body.reason : null;
      const row = await trx
        .insertInto('support_grant')
        .values({
          tenant_id: tenant.id,
          granted_by: ctx.user!.id,
          reason,
          until: sql<Date>`now() + make_interval(hours => ${GRANT_HOURS})`,
        })
        .returning(['id', 'until'])
        .executeTakeFirstOrThrow();
      await ctx.audit({
        action: 'support_access.grant',
        entityType: 'support_grant',
        entityId: row.id,
        after: { until: row.until.toISOString(), reason },
      });
      ctx.status(201);
      return { id: row.id, until: row.until, reason };
    },
  }),

  route({
    method: 'POST',
    url: '/api/settings/support-access/end',
    auth: 'user',
    permission: 'settings.manage',
    allowWhenReadOnly: true,
    async handler(ctx) {
      const { trx, tenant } = ctx;
      const ended = await trx
        .updateTable('support_grant')
        .set({ ended_at: sql<Date>`now()`, ended_by: ctx.user!.id })
        .where('tenant_id', '=', tenant.id)
        .where('ended_at', 'is', null)
        .where('until', '>', sql<Date>`now()`)
        .returning(['id'])
        .execute();
      for (const g of ended)
        await ctx.audit({ action: 'support_access.end', entityType: 'support_grant', entityId: g.id });
    },
  }),
];
