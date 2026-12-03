// D-142: the tenant downloads all its data (ZIP of CSV files). Admin only (settings.manage): the archive holds
// every customer, cost, user and the audit log. A GET, so it also works while the tenant is read-only.
import { route, type RouteDef } from '../http/route';
import { buildTenantExport } from '../services/export';

export const exportRoutes: RouteDef[] = [
  route({
    method: 'GET',
    url: '/api/export',
    auth: 'user',
    permission: 'settings.manage',
    rateLimit: { max: 3, timeWindow: '1 minute' }, // per IP: the archive is built in memory. PROPOSED.
    noSupport: true, // D-153 step 7: a support view reads screens; it never takes the whole business away
    async handler(ctx) {
      const { tenant, trx } = ctx;
      const now = new Date();
      const out = await buildTenantExport(trx, tenant, now);
      await ctx.audit({
        action: 'tenant.export',
        entityType: 'tenant',
        entityId: tenant.id,
        after: { files: out.files, rows: out.rows, bytes: out.zip.length },
      });
      const day = now.toISOString().slice(0, 10);
      ctx.header('content-type', 'application/zip');
      ctx.header('content-disposition', `attachment; filename="ezitrd-${tenant.subdomain}-${day}.zip"`);
      return out.zip;
    },
  }),
];
