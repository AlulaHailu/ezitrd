// Tenant data export (D-142): everything the business owns, as one ZIP with a CSV per table, so they can take
// their data to a spreadsheet, an accountant or another system. Runs inside the request's tenant transaction
// (RLS) and also filters by tenant_id (defence in depth). Columns come from the database itself, so a new
// column is exported without a code change; secrets are listed in OMITTED_COLUMNS and never selected.
// A new tenant TABLE must be added to EXPORT_TABLES or NOT_EXPORTED (export.int.test.ts fails otherwise).
//
// The whole archive is built in memory. Fine for beta-size tenants (measured in D-142); stream it when a
// tenant's export grows past a few tens of MB.
import { sql, type TenantTx } from '@ezitrd/db';
import { getTenantFile } from './storage';
import { zipFiles, type ZipEntry } from './zip';

/** Exported tables, in the order a reader meets them (set-up, catalog, documents, ledger, history). */
export const EXPORT_TABLES = [
  'tenant_setting',
  'role',
  'role_permission',
  'app_user',
  'user_store_access',
  'store',
  'unit_of_measure',
  'tax_rate',
  'category',
  'attribute_definition',
  'item',
  'item_attribute_value',
  'item_uom_conversion',
  'item_store_reorder',
  'vendor',
  'customer_group',
  'customer',
  'customer_group_price',
  'purchase_order',
  'purchase_order_line',
  'purchase',
  'purchase_line',
  'purchase_additional_cost',
  'purchase_additional_cost_line',
  'purchase_return',
  'purchase_return_line',
  'sale',
  'sale_line',
  'sale_line_batch',
  'sales_return',
  'sales_return_line',
  'sales_return_line_batch',
  'payment',
  'payment_allocation',
  'document_tax_line',
  'transfer',
  'transfer_line',
  'transfer_line_batch',
  'stock_adjustment',
  'adjustment_line',
  'batch',
  'stock_movement',
  'stock_balance',
  'document_sequence',
  'reminder_rule',
  'notification',
  'subscription',
  'subscription_payment',
  'audit_log',
  'support_grant',
  'support_access_log',
] as const;

/** Tenant tables left out, and why (the README lists them too). */
export const NOT_EXPORTED: Record<string, string> = {
  auth_token: 'invite and password-reset links (secrets, expire within days)',
  user_session: 'sign-in sessions (secrets)',
  idempotency_key: 'copies of recent replies kept 24 hours to stop double posting',
  notification_read: 'which reminders each person has marked as read (screen state)',
  notification_digest: 'which days the reminder email went out',
  tenant_file: 'stored files: the logo is in the archive as logo.png',
};

/** Columns never exported. */
export const OMITTED_COLUMNS: Partial<Record<string, readonly string[]>> = {
  app_user: ['password_hash', 'totp_secret', 'token_version'],
};

/** Tenant row columns that are platform plumbing, not business data. */
const TENANT_OMITTED = ['logo_path', 'plan_id'];

const NUMBER = /^[+-]?\d+(\.\d+)?$/;

/** One CSV cell. Text that a spreadsheet would run as a formula gets a leading ' (numbers are left alone). */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s: string;
  if (v instanceof Date) s = v.toISOString();
  else if (Buffer.isBuffer(v)) s = v.toString('base64');
  else if (typeof v === 'object') s = JSON.stringify(v);
  else s = String(v);
  if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !NUMBER.test(s))) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A CSV file: UTF-8 BOM (so Excel reads Amharic correctly), header row, CRLF line ends. */
export function toCsv(columns: readonly string[], rows: readonly Record<string, unknown>[]): Buffer {
  const lines = [columns.map(csvCell).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lines.join('\r\n') + '\r\n', 'utf8')]);
}

function readme(companyName: string, subdomain: string, at: Date): Buffer {
  const text = [
    `EziTrd data export: ${companyName} (${subdomain})`,
    `Made: ${at.toISOString()} (UTC)`,
    '',
    'One CSV file per table, UTF-8 with a byte-order mark, comma separated, first row = column names.',
    'Excel: open the file directly, or Data > From Text/CSV and choose UTF-8.',
    '',
    'Values are exactly as stored: amounts and quantities as decimal text (never rounded), dates as YYYY-MM-DD,',
    'times as ISO 8601 in UTC, ids as UUIDs (rows refer to each other by these ids), lists and settings as JSON.',
    "Text that starts with = + - @ and is not a number has a ' in front, so a spreadsheet does not run it.",
    '',
    'tenant.csv = your company settings. logo.png = your logo, if you uploaded one.',
    'Not included:',
    ...Object.entries(NOT_EXPORTED).map(([t, why]) => `  ${t}: ${why}`),
    ...Object.entries(OMITTED_COLUMNS).map(([t, cols]) => `  ${t}: columns ${cols!.join(', ')} (secrets)`),
    '',
  ].join('\r\n');
  return Buffer.from(text, 'utf8');
}

/** Columns of each table as the app role sees them, in table order. */
async function columnsOf(trx: TenantTx, tables: readonly string[]): Promise<Map<string, string[]>> {
  const { rows } = await sql<{ t: string; c: string }>`
    SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY(${[...tables]})
    ORDER BY table_name, ordinal_position`.execute(trx);
  const out = new Map<string, string[]>();
  for (const r of rows) {
    if (OMITTED_COLUMNS[r.t]?.includes(r.c)) continue;
    (out.get(r.t) ?? out.set(r.t, []).get(r.t)!).push(r.c);
  }
  return out;
}

async function selectRows(
  trx: TenantTx,
  table: string,
  columns: string[],
  where: { column: string; id: string },
) {
  // Table and column names come from the fixed list and the catalog, never from the request.
  const cols = sql.join(columns.map((c) => sql.ref(c)));
  const order = columns.includes('id')
    ? sql`id`
    : sql.join(columns.slice(0, Math.min(3, columns.length)).map((c) => sql.ref(c)));
  const { rows } = await sql<Record<string, unknown>>`
    SELECT ${cols} FROM ${sql.table(table)} WHERE ${sql.ref(where.column)} = ${where.id}
    ORDER BY ${order}`.execute(trx);
  return rows;
}

export interface ExportResult {
  zip: Buffer;
  files: number;
  rows: number;
}

export async function buildTenantExport(
  trx: TenantTx,
  tenant: { id: string; subdomain: string; companyName: string; logoPath: string | null },
  now = new Date(),
): Promise<ExportResult> {
  const columns = await columnsOf(trx, ['tenant', ...EXPORT_TABLES]);
  const entries: ZipEntry[] = [
    { name: 'README.txt', data: readme(tenant.companyName, tenant.subdomain, now) },
  ];
  let rows = 0;

  const tenantCols = (columns.get('tenant') ?? []).filter((c) => !TENANT_OMITTED.includes(c));
  const tenantRows = await selectRows(trx, 'tenant', tenantCols, { column: 'id', id: tenant.id });
  entries.push({ name: 'tenant.csv', data: toCsv(tenantCols, tenantRows) });

  for (const t of EXPORT_TABLES) {
    const cols = columns.get(t);
    if (!cols?.includes('tenant_id')) throw new Error(`export: ${t} has no visible tenant_id column`);
    const data = await selectRows(trx, t, cols, { column: 'tenant_id', id: tenant.id });
    rows += data.length;
    entries.push({ name: `${t}.csv`, data: toCsv(cols, data) });
  }

  if (tenant.logoPath) {
    const logo = await getTenantFile(trx, tenant.id, tenant.logoPath);
    if (logo) entries.push({ name: 'logo.png', data: logo });
  }
  return { zip: zipFiles(entries, now), files: entries.length, rows };
}
