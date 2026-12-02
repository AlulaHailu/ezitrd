// zod schemas shared by the API (validation) and the web app (forms).
import { z } from 'zod';
import { PERMISSION_KEYS } from './permissions';

/** Subdomain rule from docs/05 §2 (same regex as the tenant.subdomain CHECK). */
export const SUBDOMAIN_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** Password policy. 10–128 characters is PROPOSED (not decided by the owner). */
export const newPassword = z.string().min(10, 'At least 10 characters').max(128, 'At most 128 characters');

export const uuid = z.uuid();

/** D-152: the email is the username. `workspaceId` only when the same email + password opened several businesses
 *  and the person chose one of them (the server checks the password in that business again). */
export const loginBody = z.object({ email, password: z.string().min(1).max(128), workspaceId: uuid.optional() });
export const forgotPasswordBody = z.object({ email });
/** Used for both password reset and accepting an invite. */
export const setPasswordBody = z.object({ token: z.string().min(20).max(200), password: newPassword });
export const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(128), newPassword });

export const roleCode = z.string().min(1).max(40);

export const createUserBody = z.object({
  email,
  fullName: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).optional(),
  roleId: uuid,
});

export const updateUserBody = z
  .object({
    fullName: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    roleId: uuid.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const brandColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a colour like #0F6E56');

/** Tenant settings editable in Phase 1. Deliberately NO allow_negative_stock (Q18: no toggle in R1). */
export const updateBrandingBody = z
  .object({
    companyName: z.string().trim().min(1).max(120).optional(),
    brandColor: brandColor.optional(),
  })
  .strict();

export const permissionKey = z.enum(PERMISSION_KEYS);

export type LoginBody = z.infer<typeof loginBody>;
export type CreateUserBody = z.infer<typeof createUserBody>;
export type UpdateUserBody = z.infer<typeof updateUserBody>;
/** D-04: dates are always stored as Gregorian; this only changes how screens show and take them. */
export const CALENDARS = ['gregorian', 'ethiopian'] as const;
export type CalendarPref = (typeof CALENDARS)[number];
export const updatePreferencesBody = z.object({ calendar: z.enum(CALENDARS).optional() }).strict();

export type UpdateBrandingBody = z.infer<typeof updateBrandingBody>;
