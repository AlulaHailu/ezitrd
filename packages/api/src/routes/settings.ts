// Tenant branding (permission settings.manage), the logo for signed-in users, and the sign-in page's settings.
// Q18 (DECIDED): there is deliberately NO negative-stock setting here.
import { createHash } from 'node:crypto';
import type { TenantTx } from '@ezitrd/db';
import sharp from 'sharp';
import {
  updateBrandingBody,
  updateLanguageBody,
  updatePreferencesBody,
  type CalendarPref,
} from '@ezitrd/shared';
import { badRequest, HttpError, notFound } from '../http/errors';
import { publicRoute, route, type RouteDef } from '../http/route';
import { offeredLanguages, screenLanguage } from '../services/language';
import {
  deleteOtherTenantFiles,
  getTenantFile,
  isTenantLogoKey,
  logoKey,
  putTenantFile,
} from '../services/storage';
import { taxEnabled } from './items';
import { openSupportGrant } from './support';

const MAX_LOGO_BYTES = 1024 * 1024; // docs/05 §6
const MAX_LOGO_PIXELS = 4000 * 4000; // refuses "decompression bomb" images

function brandingOf(t: { companyName: string; brandColor: string; logoPath: string | null; status: string }) {
  return {
    companyName: t.companyName,
    brandColor: t.brandColor,
    // Fetched WITH the access token (D-152: no business is known from the address, so no public logo URL).
    // The short hash busts caches when the logo changes; the route ignores it.
    logoUrl: t.logoPath ? `/api/branding/logo?v=${t.logoPath.slice(-20, -4)}` : null,
    status: t.status,
  };
}

/** D-04 / D-110: which calendar the screens use for dates (storage is always Gregorian). */
export async function calendarPref(trx: TenantTx, tenantId: string): Promise<CalendarPref> {
  const t = await trx
    .selectFrom('tenant')
    .select('calendar_pref')
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  return t.calendar_pref as CalendarPref;
}

export const settingsRoutes: RouteDef[] = [
  publicRoute({
    method: 'GET',
    url: '/api/public/branding',
    auth: 'public',
    async handler({ deps }) {
      // D-152: before sign-in no business is known, so the sign-in pages show EziTrd itself. D-149: the language
      // switch shows only when Amharic is offered.
      return { languages: offeredLanguages(deps.config) };
    },
  }),

  route({
    method: 'GET',
    url: '/api/branding/logo',
    auth: 'user',
    permission: 'signed-in',
    async handler({ tenant, trx, header }) {
      // The key comes ONLY from the signed-in user's tenant row, and must sit under tenants/<that tenant id>/.
      if (!isTenantLogoKey(tenant.logoPath, tenant.id)) throw notFound();
      const data = await getTenantFile(trx, tenant.id, tenant.logoPath);
      if (!data) throw notFound();
      header('content-type', 'image/png');
      header('cache-control', 'private, max-age=86400'); // per user's browser only; nosniff on every answer
      return data;
    },
  }),

  route({
    method: 'GET',
    url: '/api/settings/branding',
    auth: 'user',
    permission: 'settings.manage',
    async handler({ tenant }) {
      return brandingOf(tenant);
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/settings/branding',
    auth: 'user',
    permission: 'settings.manage',
    body: updateBrandingBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      // Nothing to change: answer with the current branding (an UPDATE with no columns is invalid SQL -> was a 500).
      if (body.companyName === undefined && body.brandColor === undefined) return brandingOf(tenant);
      const before = { company_name: tenant.companyName, brand_color: tenant.brandColor };
      const updated = await trx
        .updateTable('tenant')
        .set({
          ...(body.companyName !== undefined ? { company_name: body.companyName } : {}),
          ...(body.brandColor !== undefined ? { brand_color: body.brandColor.toUpperCase() } : {}),
        })
        .where('id', '=', tenant.id)
        .returning(['company_name', 'brand_color', 'logo_path', 'status'])
        .executeTakeFirstOrThrow();
      await ctx.audit({
        action: 'settings.branding_update',
        entityType: 'tenant',
        entityId: tenant.id,
        before,
        after: { company_name: updated.company_name, brand_color: updated.brand_color },
      });
      return brandingOf({
        companyName: updated.company_name,
        brandColor: updated.brand_color,
        logoPath: updated.logo_path,
        status: updated.status,
      });
    },
  }),

  route({
    method: 'POST',
    url: '/api/settings/logo',
    auth: 'user',
    permission: 'settings.manage',
    upload: { maxBytes: MAX_LOGO_BYTES },
    async handler(ctx) {
      const { trx, tenant, file } = ctx;
      // Decide the type from the bytes, never from the client's filename or MIME type. SVG is rejected.
      let meta;
      try {
        meta = await sharp(file!.buffer, { limitInputPixels: MAX_LOGO_PIXELS }).metadata();
      } catch {
        throw badRequest('Upload a PNG or JPEG image.');
      }
      if (meta.format !== 'png' && meta.format !== 'jpeg') throw badRequest('Upload a PNG or JPEG image.');

      // Re-encode: strips metadata (EXIF, GPS) and anything hidden in the original file.
      const png = await sharp(file!.buffer, { limitInputPixels: MAX_LOGO_PIXELS })
        .rotate()
        .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer();
      const key = logoKey(tenant.id, createHash('sha256').update(png).digest('hex'));
      await putTenantFile(trx, tenant.id, key, png);
      await trx.updateTable('tenant').set({ logo_path: key }).where('id', '=', tenant.id).execute();
      await deleteOtherTenantFiles(trx, tenant.id, key);
      await ctx.audit({
        action: 'settings.logo_update',
        entityType: 'tenant',
        entityId: tenant.id,
        before: { logo_path: tenant.logoPath },
        after: { logo_path: key },
      });
      return brandingOf({ ...tenant, logoPath: key });
    },
  }),

  route({
    method: 'DELETE',
    url: '/api/settings/logo',
    auth: 'user',
    permission: 'settings.manage',
    async handler(ctx) {
      const { trx, tenant } = ctx;
      await trx.updateTable('tenant').set({ logo_path: null }).where('id', '=', tenant.id).execute();
      await deleteOtherTenantFiles(trx, tenant.id, null);
      await ctx.audit({
        action: 'settings.logo_remove',
        entityType: 'tenant',
        entityId: tenant.id,
        before: { logo_path: tenant.logoPath },
      });
      return brandingOf({ ...tenant, logoPath: null });
    },
  }),

  route({
    method: 'GET',
    url: '/api/settings/preferences',
    auth: 'user',
    permission: 'settings.manage',
    async handler({ trx, tenant }) {
      return { calendar: await calendarPref(trx, tenant.id) };
    },
  }),

  route({
    method: 'PATCH',
    url: '/api/settings/preferences',
    auth: 'user',
    permission: 'settings.manage',
    body: updatePreferencesBody,
    async handler(ctx) {
      const { trx, tenant, body } = ctx;
      const before = await calendarPref(trx, tenant.id);
      if (body.calendar !== undefined && body.calendar !== before) {
        await trx
          .updateTable('tenant')
          .set({ calendar_pref: body.calendar })
          .where('id', '=', tenant.id)
          .execute();
        await ctx.audit({
          action: 'settings.preferences_update',
          entityType: 'tenant',
          entityId: tenant.id,
          before: { calendar: before },
          after: { calendar: body.calendar },
        });
      }
      return { calendar: body.calendar ?? before };
    },
  }),

  route({
    method: 'GET',
    url: '/api/me',
    auth: 'user',
    permission: 'signed-in',
    async handler({ user, tenant, trx, deps, support }) {
      const u = user!;
      // A support view (D-153 step 7) has no app_user row: English (EziTrd staff work in English).
      const row = support
        ? { language: 'en' }
        : await trx
            .selectFrom('app_user')
            .select('language')
            .where('tenant_id', '=', tenant.id)
            .where('id', '=', u.id)
            .executeTakeFirstOrThrow();
      const grant = await openSupportGrant(trx, tenant.id);
      return {
        /** D-42: when false, the web app shows no tax fields, columns or menus at all. */
        taxEnabled: await taxEnabled(trx, tenant.id),
        calendar: await calendarPref(trx, tenant.id),
        language: screenLanguage(row.language, deps.config),
        languages: offeredLanguages(deps.config),
        user: {
          id: u.id,
          email: u.email,
          fullName: u.fullName,
          role: { id: u.roleId, code: u.roleCode, name: u.roleName },
        },
        permissions: [...u.permissions].sort(),
        tenant: { subdomain: tenant.subdomain, ...brandingOf(tenant) },
        workspace: { id: tenant.id, name: tenant.companyName },
        /** D-153 step 7: EziTrd support may see this business's data until then (banner on every page). */
        supportAccessUntil: grant?.until ?? null,
        /** Set only on a support view: who is looking, until when (read-only). */
        support: support ? { staffName: support.staffName, until: support.until } : null,
      };
    },
  }),

  // D-149: every signed-in user picks their own language. Only their own row: no user id is taken from the client.
  route({
    method: 'PATCH',
    url: '/api/me/language',
    auth: 'user',
    permission: 'signed-in',
    body: updateLanguageBody,
    async handler(ctx) {
      const { trx, tenant, body, deps } = ctx;
      const userId = ctx.user!.id;
      if (!offeredLanguages(deps.config).includes(body.language)) {
        throw new HttpError(400, 'LANGUAGE_NOT_AVAILABLE', 'This language is not available yet.');
      }
      const before = await trx
        .selectFrom('app_user')
        .select('language')
        .where('tenant_id', '=', tenant.id)
        .where('id', '=', userId)
        .executeTakeFirstOrThrow();
      if (before.language !== body.language) {
        await trx
          .updateTable('app_user')
          .set({ language: body.language })
          .where('tenant_id', '=', tenant.id)
          .where('id', '=', userId)
          .execute();
        await ctx.audit({
          action: 'user.language_update',
          entityType: 'app_user',
          entityId: userId,
          before: { language: before.language },
          after: { language: body.language },
        });
      }
      return { language: body.language };
    },
  }),
];
