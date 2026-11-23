// Permission keys (docs/05-security-multitenancy.md §3). MUST match the keys seeded by
// db/migrations/0008_provision_defaults.sql; an integration test checks this against the real database.
export const PERMISSION_KEYS = [
  'items.view',
  'items.manage',
  'categories.manage',
  'vendors.view',
  'vendors.manage',
  'customers.view',
  'customers.manage',
  'orders.view',
  'orders.manage',
  'purchases.view',
  'purchases.create',
  'purchases.cancel',
  'stores.view',
  'stores.manage',
  'transfers.view',
  'transfers.create',
  'transfers.receive',
  'stock.view',
  'stock.adjust',
  'sales.view',
  'sales.create',
  'sales.cancel',
  'sales.override_price',
  'sales.override_credit_limit',
  'returns.create',
  'payments.view',
  'payments.record',
  'reports.view',
  'reports.cost_margin',
  'dashboard.view',
  'reminders.manage',
  'users.manage',
  'roles.manage',
  'settings.manage',
  'audit.view',
  'billing.manage',
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export function isPermissionKey(v: string): v is PermissionKey {
  return (PERMISSION_KEYS as readonly string[]).includes(v);
}

export const PRESET_ROLE_CODES = ['admin', 'manager', 'storekeeper', 'sales', 'viewer'] as const;
export type PresetRoleCode = (typeof PRESET_ROLE_CODES)[number];

const MANAGER_EXCLUDED: PermissionKey[] = [
  'users.manage',
  'roles.manage',
  'settings.manage',
  'billing.manage',
];

/**
 * Preset role matrix (Q17, DECIDED 2026-11-23). The database seeds these per tenant (0008); this copy is used by
 * tests (role matrix) and by the UI to describe roles. At runtime, permissions are ALWAYS read from the database.
 */
export const PRESET_ROLE_PERMISSIONS: Record<PresetRoleCode, readonly PermissionKey[]> = {
  admin: PERMISSION_KEYS,
  manager: PERMISSION_KEYS.filter((k) => !MANAGER_EXCLUDED.includes(k)),
  storekeeper: [
    'items.view',
    'vendors.view',
    'orders.view',
    'orders.manage',
    'purchases.view',
    'purchases.create',
    'stores.view',
    'transfers.view',
    'transfers.create',
    'transfers.receive',
    'stock.view',
    'stock.adjust',
    'returns.create',
    'dashboard.view',
  ],
  sales: [
    'items.view',
    'customers.view',
    'customers.manage',
    'sales.view',
    'sales.create',
    'returns.create',
    'payments.view',
    'payments.record',
    'stock.view',
    'dashboard.view',
  ],
  viewer: PERMISSION_KEYS.filter(
    (k) =>
      (k.endsWith('.view') || k === 'reports.view' || k === 'dashboard.view') && k !== 'reports.cost_margin',
  ),
};
