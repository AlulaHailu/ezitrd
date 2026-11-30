// Phase 5 (Insight): report queries, notifications, Settings -> Reminders. Shared by web and API.
import { z } from 'zod';
import { uuid } from './schemas';
import { dateStr } from './stock';

/** Longest report period in days (one year, leap year included). */
export const MAX_REPORT_DAYS = 366;

const period = {
  /** Omitted: the default period of the report ending today. */
  from: dateStr.optional(),
  to: dateStr.optional(),
  storeId: uuid.optional(),
};
export const fastMoversQuery = z.object({
  ...period,
  limit: z.coerce.number().int().min(1).max(500).default(50),
});
export const abcQuery = z.object(period);

/** Dashboard sales periods (D-146): days ending today -> chart bucket length in days. Calendar-neutral on
 * purpose (Gregorian and Ethiopian tenants see the same windows), so no "this month". */
export const DASHBOARD_PERIODS = { 7: 1, 30: 1, 91: 7, 364: 28 } as const;
export type DashboardDays = keyof typeof DASHBOARD_PERIODS;
export const dashboardQuery = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((n) => n in DASHBOARD_PERIODS, { message: 'Choose 7, 30, 91 or 364 days' })
    .default(30),
});
export const slowStockQuery = z.object({
  storeId: uuid.optional(),
  /** No sale for this many days while holding stock = slow (D-139). */
  slowDays: z.coerce.number().int().min(1).max(3650).default(30),
  /** ... and this many = dead. Must be more than slowDays. */
  deadDays: z.coerce.number().int().min(2).max(3650).default(90),
});

/** Reminder kinds a tenant can configure. trial_ending is platform-side (Phase 6) and not listed. */
export const REMINDER_KINDS = [
  'cash_collection',
  'payable_due',
  'min_stock',
  'out_of_stock',
  'po_overdue',
] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];
/** Kinds with a "days before due" parameter. */
export const DUE_REMINDER_KINDS: readonly ReminderKind[] = ['cash_collection', 'payable_due'];

export const updateRemindersBody = z
  .object({
    rules: z
      .array(
        z
          .object({
            kind: z.enum(REMINDER_KINDS),
            isActive: z.boolean().optional(),
            inApp: z.boolean().optional(),
            email: z.boolean().optional(),
            /** cash_collection / payable_due only: remind this many days before the due date (0 = on the day). */
            daysBeforeDue: z.number().int().min(0).max(60).optional(),
          })
          .strict(),
      )
      .max(REMINDER_KINDS.length),
  })
  .strict();
export type UpdateRemindersBody = z.infer<typeof updateRemindersBody>;

export const notificationsQuery = z.object({
  /** true = only the ones this user has not read. Resolved reminders are never listed. */
  unread: z.enum(['true', 'false']).optional(),
});
