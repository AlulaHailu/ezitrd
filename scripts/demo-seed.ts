// Demo data: one year of trading for a new tenant, 4 stores, 200 sales per month. LOCAL / DEV ONLY.
//
//   pnpm exec tsx scripts/demo-seed.ts [--subdomain sample]   (--subdomain = the internal workspace code, D-152) [--sales-per-month 200] [--seed 42] [--throwaway]
//
// Writes into the database named by PG_DATABASE in .env (normally ezitrd_dev) as a NEW tenant; other tenants are
// not touched. Refuses if the subdomain already exists. --throwaway writes into a new ezitrd_test_* database
// instead (needs the PG superuser; test runs drop old ones), to try the script without touching the dev database. Everything goes through the real API handler, day by day
// in date order, so stock, FIFO costs, balances and the audit log are exactly what the screens would produce.
//
// What it creates (all names and numbers are made up; prices are ESTIMATED sample values, not market data):
//   - 4 stores: Merkato warehouse (the default MAIN store, renamed), Piassa shop, Bole shop, Adama branch
//   - categories, ~50 items, 8 vendors (2 import in USD), 36 business customers + the walk-in customer
//   - opening stock on the first day; weekly purchases into the warehouse (imports with freight + customs);
//     transfers to the shops on Tuesdays and Fridays (Adama receives the next day)
//   - <sales-per-month> sales in each of the last 12 months (this month included, up to today), cash and credit,
//     with seasonal peaks (Meskel / new school year in September, Genna and Timket, Fasika) and slow growth
//   - customer payments (prompt, slow and late payers; some never pay), vendor payments, a few customer and
//     vendor returns, monthly damage/count adjustments, price rises every quarter, reorder levels per store,
//     and 3 open purchase orders at the end
//
// The backdate window is widened for the run (D-92: the Admin widens it, posts, sets it back) and put back to
// what it was at the end. Quantities are whole pieces, kept as JS integers (exact); money uses decimal.js.
import { parseArgs } from 'node:util';
import { Passwords } from '../packages/api/src/auth/crypto';
import { loadConfig } from '../packages/api/src/config';
import { createHandler } from '../packages/api/src/http/handle';
import { createTenant, openPlatformDb } from '../packages/api/src/platform/tenants';
import { MemoryMailer } from '../packages/api/src/services/mail';
import { createAppDb } from '../packages/db/src/index';
import { createTestDatabase } from '../packages/db/src/testing';
import { D, money, type Dec } from '../packages/shared/src/money';

try {
  process.loadEnvFile('.env');
} catch {
  /* real environment variables */
}

const { values: a } = parseArgs({
  options: {
    subdomain: { type: 'string', default: 'sample' },
    'sales-per-month': { type: 'string', default: '200' },
    seed: { type: 'string', default: '42' },
    throwaway: { type: 'boolean', default: false },
  },
});
const SUBDOMAIN = a.subdomain!;
const SALES_PER_MONTH = Number(a['sales-per-month']);
const EMAIL = 'owner@example.com';
const PASSWORD = 'sample password 1';

// ---------------------------------------------------------------- random numbers (seeded, repeatable)
let rngState = Number(a.seed) >>> 0;
function rnd(): number {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
const chance = (p: number) => rnd() < p;
function pick<T>(xs: readonly T[]): T {
  return xs[Math.floor(rnd() * xs.length)]!;
}
function pickWeighted<T>(xs: readonly T[], weight: (x: T) => number): T | undefined {
  const total = xs.reduce((s, x) => s + weight(x), 0);
  if (total <= 0) return undefined;
  let r = rnd() * total;
  for (const x of xs) {
    r -= weight(x);
    if (r <= 0) return x;
  }
  return xs[xs.length - 1];
}

// ---------------------------------------------------------------- dates (business dates 'YYYY-MM-DD')
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayOfWeek = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const monthOf = (d: string) => Number(d.slice(5, 7)); // 1..12
const [ty, tm] = [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7))];
const START = new Date(Date.UTC(ty, tm - 1 - 11, 1)).toISOString().slice(0, 10); // first day, 11 months back
const monthIndex = (d: string) =>
  (Number(d.slice(0, 4)) - Number(START.slice(0, 4))) * 12 + monthOf(d) - monthOf(START);

// ---------------------------------------------------------------- catalogue (ESTIMATED sample prices, ETB)
type Season = Partial<Record<number, number>>; // calendar month -> demand multiplier
const SEPT: Season = { 9: 3, 10: 1.4, 8: 1.3 }; // new school year
const HOLIDAY_FOOD: Season = { 9: 1.4, 1: 1.5, 4: 1.6, 12: 1.2 }; // Meskel / new year, Genna + Timket, Fasika
const HOLIDAY_TEXTILE: Season = { 9: 2, 1: 2, 4: 1.5 };
const RAINY_LOW: Season = { 7: 0.55, 8: 0.6, 6: 0.8 }; // building slows in the rainy season
const COLD: Season = { 6: 1.6, 7: 1.8, 8: 1.6 };

interface ItemDef {
  sku: string;
  name: string;
  cat: string; // "Top > Sub"
  unit: string;
  cost: string; // ETB at the start of the year
  price: string;
  weight: number; // popularity
  wq: number; // typical quantity on a warehouse line
  vendor: string;
  season?: Season;
  dead?: true; // opening stock only, (almost) never sold or bought again
}
const V = {
  grain: 'Abay Grain Suppliers PLC',
  oil: 'Ethio Edible Oil Distributors',
  home: 'Sheger Household Goods',
  phones: 'Shenzhen Mobile Trading Co.',
  power: 'Guangzhou Power & Light Ltd',
  hardware: 'Addis Hardware Importers',
  cement: 'Mugher Road Cement Agents',
  cloth: 'Bahir Dar Textile Wholesale',
  paper: 'Kality Paper & Stationery',
} as const;
const USD_VENDORS = new Set<string>([V.phones, V.power]);

const ITEMS: ItemDef[] = [
  // Food & groceries
  {
    sku: 'FD-001',
    name: 'Sunflower oil 5 L',
    cat: 'Food & groceries > Cooking oil',
    unit: 'pcs',
    cost: '1150',
    price: '1350',
    weight: 18,
    wq: 20,
    vendor: V.oil,
    season: HOLIDAY_FOOD,
  },
  {
    sku: 'FD-002',
    name: 'Sunflower oil 1 L',
    cat: 'Food & groceries > Cooking oil',
    unit: 'pcs',
    cost: '245',
    price: '290',
    weight: 12,
    wq: 48,
    vendor: V.oil,
    season: HOLIDAY_FOOD,
  },
  {
    sku: 'FD-003',
    name: 'Palm oil 20 L',
    cat: 'Food & groceries > Cooking oil',
    unit: 'pcs',
    cost: '3900',
    price: '4500',
    weight: 7,
    wq: 6,
    vendor: V.oil,
    season: HOLIDAY_FOOD,
  },
  {
    sku: 'FD-010',
    name: 'Basmati rice 25 kg',
    cat: 'Food & groceries > Rice & pasta',
    unit: 'pcs',
    cost: '3300',
    price: '3800',
    weight: 6,
    wq: 6,
    vendor: V.grain,
  },
  {
    sku: 'FD-011',
    name: 'Pasta 500 g, carton of 20',
    cat: 'Food & groceries > Rice & pasta',
    unit: 'ctn',
    cost: '1050',
    price: '1250',
    weight: 10,
    wq: 15,
    vendor: V.grain,
    season: HOLIDAY_FOOD,
  },
  {
    sku: 'FD-012',
    name: 'Macaroni 500 g, carton of 20',
    cat: 'Food & groceries > Rice & pasta',
    unit: 'ctn',
    cost: '1000',
    price: '1200',
    weight: 8,
    wq: 12,
    vendor: V.grain,
  },
  {
    sku: 'FD-020',
    name: 'Sugar 50 kg',
    cat: 'Food & groceries > Sugar & flour',
    unit: 'pcs',
    cost: '5200',
    price: '5900',
    weight: 14,
    wq: 8,
    vendor: V.grain,
    season: HOLIDAY_FOOD,
  },
  {
    sku: 'FD-021',
    name: 'Wheat flour 50 kg',
    cat: 'Food & groceries > Sugar & flour',
    unit: 'pcs',
    cost: '3600',
    price: '4100',
    weight: 12,
    wq: 10,
    vendor: V.grain,
    season: HOLIDAY_FOOD,
  },
  {
    sku: 'FD-022',
    name: 'Lentils (red) 25 kg',
    cat: 'Food & groceries > Sugar & flour',
    unit: 'pcs',
    cost: '2900',
    price: '3350',
    weight: 5,
    wq: 5,
    vendor: V.grain,
    season: { 2: 1.5, 3: 1.5 },
  },
  // Household
  {
    sku: 'HH-001',
    name: 'Detergent powder 5 kg',
    cat: 'Household > Cleaning',
    unit: 'pcs',
    cost: '520',
    price: '640',
    weight: 10,
    wq: 24,
    vendor: V.home,
  },
  {
    sku: 'HH-002',
    name: 'Liquid soap 5 L',
    cat: 'Household > Cleaning',
    unit: 'pcs',
    cost: '430',
    price: '540',
    weight: 7,
    wq: 20,
    vendor: V.home,
  },
  {
    sku: 'HH-003',
    name: 'Bar soap, box of 48',
    cat: 'Household > Cleaning',
    unit: 'box',
    cost: '1150',
    price: '1400',
    weight: 8,
    wq: 10,
    vendor: V.home,
  },
  {
    sku: 'HH-010',
    name: 'Plastic jerrycan 20 L',
    cat: 'Household > Plastics',
    unit: 'pcs',
    cost: '230',
    price: '300',
    weight: 6,
    wq: 30,
    vendor: V.home,
  },
  {
    sku: 'HH-011',
    name: 'Plastic chair',
    cat: 'Household > Plastics',
    unit: 'pcs',
    cost: '650',
    price: '850',
    weight: 5,
    wq: 20,
    vendor: V.home,
    season: { 9: 1.5, 1: 1.5 },
  },
  {
    sku: 'HH-012',
    name: 'Basin 40 L',
    cat: 'Household > Plastics',
    unit: 'pcs',
    cost: '180',
    price: '250',
    weight: 4,
    wq: 24,
    vendor: V.home,
  },
  {
    sku: 'HH-013',
    name: 'Thermos flask 1.8 L',
    cat: 'Household > Plastics',
    unit: 'pcs',
    cost: '540',
    price: '720',
    weight: 3,
    wq: 12,
    vendor: V.home,
    season: COLD,
  },
  // Electronics
  {
    sku: 'EL-001',
    name: 'Smartphone A15 128 GB',
    cat: 'Electronics > Mobile phones',
    unit: 'pcs',
    cost: '13500',
    price: '15800',
    weight: 6,
    wq: 4,
    vendor: V.phones,
    season: { 9: 1.4, 1: 1.3 },
  },
  {
    sku: 'EL-002',
    name: 'Smartphone Note 13 256 GB',
    cat: 'Electronics > Mobile phones',
    unit: 'pcs',
    cost: '21000',
    price: '24500',
    weight: 3,
    wq: 2,
    vendor: V.phones,
    season: { 9: 1.4, 1: 1.3 },
  },
  {
    sku: 'EL-003',
    name: 'Feature phone 105',
    cat: 'Electronics > Mobile phones',
    unit: 'pcs',
    cost: '1350',
    price: '1700',
    weight: 7,
    wq: 10,
    vendor: V.phones,
  },
  {
    sku: 'EL-010',
    name: 'USB-C charger 25 W',
    cat: 'Electronics > Accessories',
    unit: 'pcs',
    cost: '280',
    price: '400',
    weight: 9,
    wq: 25,
    vendor: V.phones,
  },
  {
    sku: 'EL-011',
    name: 'Power bank 10000 mAh',
    cat: 'Electronics > Accessories',
    unit: 'pcs',
    cost: '900',
    price: '1250',
    weight: 6,
    wq: 10,
    vendor: V.phones,
  },
  {
    sku: 'EL-012',
    name: 'Earphones, wired',
    cat: 'Electronics > Accessories',
    unit: 'pcs',
    cost: '120',
    price: '200',
    weight: 8,
    wq: 40,
    vendor: V.phones,
  },
  {
    sku: 'EL-013',
    name: 'Phone case, assorted',
    cat: 'Electronics > Accessories',
    unit: 'pcs',
    cost: '80',
    price: '150',
    weight: 7,
    wq: 50,
    vendor: V.phones,
  },
  {
    sku: 'EL-020',
    name: 'LED bulb 12 W',
    cat: 'Electronics > Lighting & power',
    unit: 'pcs',
    cost: '75',
    price: '110',
    weight: 10,
    wq: 60,
    vendor: V.power,
  },
  {
    sku: 'EL-021',
    name: 'Solar lantern',
    cat: 'Electronics > Lighting & power',
    unit: 'pcs',
    cost: '950',
    price: '1300',
    weight: 4,
    wq: 8,
    vendor: V.power,
    season: RAINY_LOW,
  },
  {
    sku: 'EL-022',
    name: 'Extension cable, 4-way',
    cat: 'Electronics > Lighting & power',
    unit: 'pcs',
    cost: '380',
    price: '520',
    weight: 6,
    wq: 15,
    vendor: V.power,
  },
  {
    sku: 'EL-023',
    name: 'Stabilizer 1000 VA',
    cat: 'Electronics > Lighting & power',
    unit: 'pcs',
    cost: '2600',
    price: '3300',
    weight: 2,
    wq: 3,
    vendor: V.power,
  },
  // Hardware & building
  {
    sku: 'HW-001',
    name: 'Cement OPC 50 kg',
    cat: 'Hardware > Building materials',
    unit: 'pcs',
    cost: '1250',
    price: '1450',
    weight: 22,
    wq: 40,
    vendor: V.cement,
    season: RAINY_LOW,
  },
  {
    sku: 'HW-002',
    name: 'Corrugated iron sheet 0.3 mm',
    cat: 'Hardware > Building materials',
    unit: 'pcs',
    cost: '680',
    price: '820',
    weight: 12,
    wq: 30,
    vendor: V.hardware,
    season: RAINY_LOW,
  },
  {
    sku: 'HW-003',
    name: 'Nails 3 in',
    cat: 'Hardware > Building materials',
    unit: 'kg',
    cost: '120',
    price: '165',
    weight: 9,
    wq: 25,
    vendor: V.hardware,
    season: RAINY_LOW,
  },
  {
    sku: 'HW-004',
    name: 'Paint, white 4 L',
    cat: 'Hardware > Building materials',
    unit: 'pcs',
    cost: '1150',
    price: '1450',
    weight: 6,
    wq: 8,
    vendor: V.hardware,
    season: { 9: 1.6, 12: 1.3, 1: 1.3 },
  },
  {
    sku: 'HW-005',
    name: 'Reinforcement bar 12 mm',
    cat: 'Hardware > Building materials',
    unit: 'pcs',
    cost: '890',
    price: '1040',
    weight: 8,
    wq: 30,
    vendor: V.hardware,
    season: RAINY_LOW,
  },
  {
    sku: 'HW-010',
    name: 'Hammer 500 g',
    cat: 'Hardware > Tools',
    unit: 'pcs',
    cost: '280',
    price: '380',
    weight: 3,
    wq: 10,
    vendor: V.hardware,
  },
  {
    sku: 'HW-011',
    name: 'Screwdriver set, 6 pieces',
    cat: 'Hardware > Tools',
    unit: 'pcs',
    cost: '340',
    price: '470',
    weight: 3,
    wq: 8,
    vendor: V.hardware,
  },
  {
    sku: 'HW-012',
    name: 'Measuring tape 5 m',
    cat: 'Hardware > Tools',
    unit: 'pcs',
    cost: '150',
    price: '220',
    weight: 3,
    wq: 12,
    vendor: V.hardware,
  },
  {
    sku: 'HW-020',
    name: 'PVC pipe 1/2 in, 6 m',
    cat: 'Hardware > Plumbing',
    unit: 'pcs',
    cost: '210',
    price: '290',
    weight: 6,
    wq: 20,
    vendor: V.hardware,
    season: RAINY_LOW,
  },
  {
    sku: 'HW-021',
    name: 'Water tap, brass',
    cat: 'Hardware > Plumbing',
    unit: 'pcs',
    cost: '420',
    price: '580',
    weight: 4,
    wq: 10,
    vendor: V.hardware,
  },
  {
    sku: 'HW-022',
    name: 'Ball valve 1 in',
    cat: 'Hardware > Plumbing',
    unit: 'pcs',
    cost: '350',
    price: '480',
    weight: 3,
    wq: 10,
    vendor: V.hardware,
  },
  // Textiles
  {
    sku: 'TX-001',
    name: 'Cotton fabric roll 50 m',
    cat: 'Textiles > Fabrics',
    unit: 'pcs',
    cost: '4200',
    price: '5100',
    weight: 4,
    wq: 4,
    vendor: V.cloth,
    season: HOLIDAY_TEXTILE,
  },
  {
    sku: 'TX-002',
    name: 'Netela scarf',
    cat: 'Textiles > Fabrics',
    unit: 'pcs',
    cost: '350',
    price: '520',
    weight: 5,
    wq: 20,
    vendor: V.cloth,
    season: HOLIDAY_TEXTILE,
  },
  {
    sku: 'TX-003',
    name: 'Gabi blanket',
    cat: 'Textiles > Fabrics',
    unit: 'pcs',
    cost: '1400',
    price: '1900',
    weight: 3,
    wq: 6,
    vendor: V.cloth,
    season: { ...COLD, 1: 1.5 },
  },
  {
    sku: 'TX-010',
    name: 'School uniform set',
    cat: 'Textiles > Clothing',
    unit: 'pcs',
    cost: '900',
    price: '1200',
    weight: 3,
    wq: 15,
    vendor: V.cloth,
    season: { 8: 2.5, 9: 4, 10: 1.5 },
  },
  {
    sku: 'TX-011',
    name: 'Plain T-shirt, pack of 10',
    cat: 'Textiles > Clothing',
    unit: 'pcs',
    cost: '1300',
    price: '1700',
    weight: 4,
    wq: 6,
    vendor: V.cloth,
  },
  // Stationery
  {
    sku: 'ST-001',
    name: 'Exercise book 50 sheets, dozen',
    cat: 'Stationery > School',
    unit: 'pcs',
    cost: '280',
    price: '360',
    weight: 6,
    wq: 30,
    vendor: V.paper,
    season: SEPT,
  },
  {
    sku: 'ST-002',
    name: 'Ballpoint pen, box of 50',
    cat: 'Stationery > School',
    unit: 'box',
    cost: '380',
    price: '500',
    weight: 5,
    wq: 10,
    vendor: V.paper,
    season: SEPT,
  },
  {
    sku: 'ST-003',
    name: 'School bag',
    cat: 'Stationery > School',
    unit: 'pcs',
    cost: '650',
    price: '900',
    weight: 3,
    wq: 10,
    vendor: V.paper,
    season: { 8: 2, 9: 4, 10: 1.2 },
  },
  {
    sku: 'ST-010',
    name: 'A4 paper, ream',
    cat: 'Stationery > Office',
    unit: 'pcs',
    cost: '620',
    price: '750',
    weight: 7,
    wq: 20,
    vendor: V.paper,
  },
  {
    sku: 'ST-011',
    name: 'Box file',
    cat: 'Stationery > Office',
    unit: 'pcs',
    cost: '95',
    price: '140',
    weight: 3,
    wq: 24,
    vendor: V.paper,
  },
  // Slow and dead stock (for the slow/dead report)
  {
    sku: 'EL-090',
    name: 'Fax machine',
    cat: 'Electronics > Lighting & power',
    unit: 'pcs',
    cost: '6000',
    price: '7500',
    weight: 0.02,
    wq: 1,
    vendor: V.power,
    dead: true,
  },
  {
    sku: 'EL-091',
    name: 'DVD player',
    cat: 'Electronics > Lighting & power',
    unit: 'pcs',
    cost: '2100',
    price: '2800',
    weight: 0.08,
    wq: 1,
    vendor: V.power,
    dead: true,
  },
  {
    sku: 'HW-090',
    name: 'Kerosene stove',
    cat: 'Hardware > Tools',
    unit: 'pcs',
    cost: '850',
    price: '1150',
    weight: 0,
    wq: 1,
    vendor: V.hardware,
    dead: true,
  },
];

// ---------------------------------------------------------------- stores, customers, vendors
const STORES = [
  { code: 'MAIN', name: 'Merkato warehouse', location: 'Merkato, Addis Ababa', share: 0.34, factor: 1 },
  { code: 'PIA', name: 'Piassa shop', location: 'Piassa, Addis Ababa', share: 0.24, factor: 0.25 },
  { code: 'BOLE', name: 'Bole shop', location: 'Bole, Addis Ababa', share: 0.23, factor: 0.25 },
  { code: 'ADM', name: 'Adama branch', location: 'Adama', share: 0.19, factor: 0.4 },
] as const;
type Payer = 'prompt' | 'slow' | 'late';
const CUSTOMER_NAMES = [
  'Abebe Kebede General Trading',
  'Tsehay Retail Shop',
  'Hiwot Supermarket',
  'Selam Mini Market',
  'Dawit Building Materials',
  'Meron Household Store',
  'Yonas Electronics',
  'Kidist Cosmetics & Home',
  'Bereket Construction PLC',
  'Lemlem Grocery',
  'Getachew & Sons Trading',
  'Mulu Wholesale Shop',
  'Biruk Hardware',
  'Almaz Cafe & Restaurant',
  'Fasil Stationery Center',
  'Rahel Fashion House',
  'Tesfaye Mobile Center',
  'Genet Hotel',
  'Solomon Contractors',
  'Eyerusalem School Supplies',
  'Hana Mini Market',
  'Mekdes Kitchen Supplies',
  'Nahom Electrical Works',
  'Saba Grocery',
  'Tewodros Building Supply',
  'Adama Retailers Union',
  'Nazret Hardware Center',
  'Wonji Grocery',
  'Modjo Trading',
  'Bishoftu Mini Market',
  'Sami Phone Accessories',
  'Abeba Textile Shop',
  'Kaleab General Store',
  'Ruth Bakery',
  'Mesfin Plumbing Works',
  'Liya Office Supplies',
];

// ---------------------------------------------------------------- API client (the real handler, in process)
const config = loadConfig({
  ...(a.throwaway ? { PG_DATABASE: await createTestDatabase() } : {}),
  MAIL_TRANSPORT: 'console',
});
const database = config.database;
const platform = openPlatformDb(config);
const db = createAppDb({ database: config.database, max: 4 });
const app = createHandler({
  config,
  db,
  mailer: new MemoryMailer(),
  passwords: new Passwords(config.argon2),
});
let token = '';
let tenantId = ''; // D-152: the same email may open other businesses in this database; sign in to this one
let calls = 0;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api(method: string, url: string, body?: unknown, retry = true): Promise<any> {
  const headers = new Headers({ 'x-forwarded-for': '10.9.9.8' }); // D-152: no Host; the token names the business
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (body !== undefined) headers.set('content-type', 'application/json');
  const res = await app(
    new Request(`http://localhost${url}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  calls++;
  const text = await res.text();
  if (res.status === 401 && retry && token) {
    await login(); // access token lasts 15 minutes; this run takes longer
    return api(method, url, body, false);
  }
  if (res.status >= 400) throw new Error(`${method} ${url} -> ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}
async function login(): Promise<void> {
  token = '';
  token = (await api('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD, workspaceId: tenantId }))
    .accessToken as string;
}

// ---------------------------------------------------------------- simulated stock (to never ask for more than is there)
const onHand: number[][] = STORES.map(() => ITEMS.map(() => 0)); // [store][item]
const inflation = (d: string): Dec => new D('1.012').pow(Math.max(0, monthIndex(d))); // ~15 % a year, ESTIMATED
const trend = (d: string) => 0.85 + (0.3 * Math.max(0, monthIndex(d))) / 11; // slow growth over the year
const seasonOf = (it: ItemDef, d: string) => it.season?.[monthOf(d)] ?? 1;
const totalWeight = ITEMS.reduce((s, it) => s + it.weight, 0);
const LINES_PER_SALE = [2.6, 1.8, 1.8, 2.2];
/** Expected units per month of item i in store s (used for stock targets and reorder levels). */
function monthlyDemand(s: number, i: number, d: string): number {
  const it = ITEMS[i]!;
  const peak = Math.max(seasonOf(it, d), seasonOf(it, addDays(d, 20)));
  return (
    SALES_PER_MONTH *
    STORES[s]!.share *
    LINES_PER_SALE[s]! *
    (it.weight / totalWeight) *
    it.wq *
    STORES[s]!.factor *
    trend(d) *
    peak
  );
}
const shopTarget = (s: number, i: number, d: string) => Math.max(3, Math.ceil(monthlyDemand(s, i, d) * 0.75));
const shopMin = (s: number, i: number, d: string) => Math.max(1, Math.ceil(shopTarget(s, i, d) * 0.4));
const whNeed = (i: number, d: string) => STORES.reduce((sum, _s, s) => sum + monthlyDemand(s, i, d), 0);
const whTarget = (i: number, d: string) => Math.max(5, Math.ceil(whNeed(i, d) * 1.6));
const whMin = (i: number, d: string) => Math.max(2, Math.ceil(whNeed(i, d) * 0.8));
const costOn = (it: ItemDef, d: string) => money(new D(it.cost).times(inflation(d)));

// ---------------------------------------------------------------- run
interface OpenDoc {
  id: string;
  partyId: string;
  due: string; // date to pay
  amount: Dec | 'all';
  refetch: boolean; // a return credited it: ask the server what is still owed
}
const customerPays: OpenDoc[] = [];
const vendorPays: OpenDoc[] = [];
const counts = {
  sales: 0,
  credit: 0,
  purchases: 0,
  transfers: 0,
  payIn: 0,
  payOut: 0,
  salesReturns: 0,
  purchaseReturns: 0,
  adjustments: 0,
};

async function main() {
  console.log(
    `database ${database}, tenant ${SUBDOMAIN}, ${START} .. ${TODAY}, ${SALES_PER_MONTH} sales a month`,
  );

  const created = await createTenant(platform, config, {
    subdomain: SUBDOMAIN,
    companyName: 'Sample Trading PLC',
    adminEmail: EMAIL,
    adminName: 'Sample Owner',
  });
  tenantId = created.tenantId;
  const invite = new URL(created.inviteLink).searchParams.get('token');
  await api('POST', '/api/auth/accept-invite', { token: invite, password: PASSWORD });
  await login();

  const oldWindow = (await api('GET', '/api/settings/stock')).backdateWindowDays as number;
  await api('PATCH', '/api/settings/stock', { backdateWindowDays: daysBetween(START, TODAY) + 5 });

  // Stores: rename MAIN, add three.
  const storeIds: string[] = [];
  const existing = (await api('GET', '/api/stores')).stores as { id: string; code: string }[];
  const main = existing.find((s) => s.code === 'MAIN')!;
  await api('PATCH', `/api/stores/${main.id}`, { name: STORES[0].name, location: STORES[0].location });
  storeIds.push(main.id);
  for (const s of STORES.slice(1))
    storeIds.push(
      (await api('POST', '/api/stores', { code: s.code, name: s.name, location: s.location })).store.id,
    );

  // Categories and items (CSV import, like a real first day).
  const parents = new Map<string, string>();
  for (const path of [...new Set(ITEMS.map((it) => it.cat))]) {
    const [top, sub] = path.split(' > ') as [string, string];
    if (!parents.has(top))
      parents.set(top, (await api('POST', '/api/categories', { name: top })).category.id);
    await api('POST', '/api/categories', { name: sub, parentId: parents.get(top) });
  }
  const csvCell = (s: string) => (/[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const itemCsv = ['sku,name,category,base_unit,default_price'];
  for (const it of ITEMS) itemCsv.push([it.sku, it.name, it.cat, it.unit, it.price].map(csvCell).join(','));
  await api('POST', '/api/import/items', { csv: itemCsv.join('\n'), dryRun: false });
  const listed = (await api('GET', '/api/items?limit=500')).items as { id: string; sku: string }[];
  const itemId = ITEMS.map((it) => listed.find((x) => x.sku === it.sku)!.id);

  // Reorder levels per store (low-stock reminders use them).
  for (let i = 0; i < ITEMS.length; i++) {
    if (ITEMS[i]!.dead) continue;
    const mid = addDays(START, 150); // a season-neutral month
    const reorder = storeIds.map((storeId, s) => ({
      storeId,
      minQty: String(s === 0 ? whMin(i, mid) : shopMin(s, i, mid)),
      reorderQty: String(s === 0 ? whTarget(i, mid) : shopTarget(s, i, mid)),
    }));
    await api('PATCH', `/api/items/${itemId[i]}`, { reorder });
  }

  // Vendors and customers.
  const vendorId = new Map<string, string>();
  let tin = 100_000_100;
  for (const name of Object.values(V)) {
    const usd = USD_VENDORS.has(name);
    const body = {
      name,
      phone: `+2511155${between(10000, 99999)}`,
      tin: usd ? null : String(tin++).padStart(10, '0'),
      address: usd ? 'China' : 'Addis Ababa',
      defaultCurrency: usd ? 'USD' : 'ETB',
      paymentTermsDays: usd ? 0 : pick([15, 30, 30, 45]),
    };
    vendorId.set(name, (await api('POST', '/api/vendors', body)).vendor.id);
  }
  const keyGroup = (await api('POST', '/api/customer-groups', { name: 'Key accounts', discountPct: '2' }))
    .group.id;
  const customers: { id: string; home: number; payer: Payer; neverPays: boolean; size: number }[] = [];
  for (let c = 0; c < CUSTOMER_NAMES.length; c++) {
    const home = c >= 25 && c < 30 ? 3 : c % 7 === 0 ? 1 : c % 7 === 1 ? 2 : 0; // Adama customers buy in Adama
    const payer: Payer = c % 5 === 0 ? 'slow' : c % 9 === 4 ? 'late' : 'prompt';
    const key = c % 6 === 2;
    const body = {
      name: CUSTOMER_NAMES[c]!,
      customerType: 'wholesale',
      groupId: key ? keyGroup : null,
      phone: `09${between(10_000_000, 99_999_999)}`,
      tin: String(tin++).padStart(10, '0'),
      address: home === 3 ? 'Adama' : 'Addis Ababa',
      creditLimit: pick(['150000', '250000', '400000', '600000']),
      paymentTermsDays: pick([15, 30, 30, 30, 45]),
    };
    const id = (await api('POST', '/api/customers', body)).customer.id;
    customers.push({
      id,
      home,
      payer,
      neverPays: payer === 'late' && c % 2 === 0,
      size: key ? 1.6 : 0.6 + rnd(),
    });
  }
  const walkIn = (
    (await api('GET', '/api/customers?limit=500')).customers as { id: string; customerType: string }[]
  ).find((c) => c.customerType === 'one_time')!.id;

  // Sales dates: SALES_PER_MONTH per calendar month, spread over the days (none on Sundays at the warehouse).
  const saleDays = new Map<string, number>();
  for (let m = 0; m < 12; m++) {
    const first = new Date(Date.UTC(Number(START.slice(0, 4)), monthOf(START) - 1 + m, 1))
      .toISOString()
      .slice(0, 10);
    const lastOfMonth = addDays(
      new Date(Date.UTC(Number(first.slice(0, 4)), monthOf(first), 1)).toISOString().slice(0, 10),
      -1,
    );
    const last = lastOfMonth < TODAY ? lastOfMonth : TODAY;
    const days: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
    for (let k = 0; k < SALES_PER_MONTH; k++) {
      const d = pickWeighted(days, (x) => (dayOfWeek(x) === 0 ? 0.3 : dayOfWeek(x) === 6 ? 1.3 : 1))!;
      saleDays.set(d, (saleDays.get(d) ?? 0) + 1);
    }
  }

  // Day 1: opening stock in every store at its target (FIFO starts from these batches).
  for (let s = 0; s < STORES.length; s++) {
    const lines = ITEMS.flatMap((it, i) => {
      const q = it.dead
        ? s === 0
          ? between(4, 12)
          : 0
        : s === 0
          ? whTarget(i, START)
          : shopTarget(s, i, START);
      if (q <= 0) return [];
      onHand[s]![i]! += q;
      return [{ itemId: itemId[i], qtyDelta: String(q), unitCost: money(new D(it.cost).times('0.97')) }];
    });
    const adj = (
      await api('POST', '/api/adjustments', {
        storeId: storeIds[s],
        adjustmentDate: START,
        reason: 'opening',
        note: 'Opening stock',
        lines,
      })
    ).adjustment.id;
    await api('POST', `/api/adjustments/${adj}/post`, {});
  }

  const pendingReceive: { id: string; store: number; lines: [number, number][]; on: string }[] = [];
  const recentPurchases: {
    id: string;
    date: string;
    lines: { lineId: string; item: number; qty: number }[];
    vendor: string;
  }[] = [];
  const recentCreditSales: {
    id: string;
    date: string;
    store: number;
    lines: { lineId: string; item: number; qty: number }[];
    due: OpenDoc | undefined;
  }[] = [];

  for (let day = START; day <= TODAY; day = addDays(day, 1)) {
    const dow = dayOfWeek(day);

    // Adama transfers sent yesterday arrive today.
    for (const t of pendingReceive.filter((p) => p.on === day)) {
      await api('POST', `/api/transfers/${t.id}/receive`, { receivedDate: day });
      for (const [i, q] of t.lines) onHand[t.store]![i]! += q;
    }
    pendingReceive.splice(0, pendingReceive.length, ...pendingReceive.filter((p) => p.on !== day));

    // Price rise every quarter.
    if (day !== START && day.endsWith('-01') && monthIndex(day) % 3 === 0) {
      for (let i = 0; i < ITEMS.length; i++) {
        const price = new D(ITEMS[i]!.price)
          .times(inflation(day))
          .div(5)
          .toDecimalPlaces(0, D.ROUND_HALF_UP)
          .times(5);
        await api('PATCH', `/api/items/${itemId[i]}`, { defaultSalePrice: money(price) });
      }
    }

    // Mondays: the warehouse buys what is below its minimum, one purchase per vendor.
    if (dow === 1 && day !== START) {
      for (const vendor of Object.values(V)) {
        const lines = ITEMS.flatMap((it, i) => {
          if (it.vendor !== vendor || it.dead) return [];
          const need = whTarget(i, day) - onHand[0]![i]!;
          return onHand[0]![i]! < whMin(i, day) + Math.ceil(whNeed(i, day) * 0.25) && need > 0
            ? [{ i, q: need }]
            : [];
        });
        if (lines.length === 0) continue;
        const usd = USD_VENDORS.has(vendor);
        const rate = new D(135).plus(new D(20).times(monthIndex(day)).div(11)).toDecimalPlaces(4); // ESTIMATED sample rate
        const unitPrice = (i: number) => {
          const etb = new D(costOn(ITEMS[i]!, day)).times(usd ? '0.88' : '1'); // imports: freight + customs added below
          return usd ? etb.div(rate).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2) : etb.toFixed(2);
        };
        const goodsEtb = lines.reduce(
          (sum, l) => sum.plus(new D(unitPrice(l.i)).times(l.q).times(usd ? rate : 1)),
          new D(0),
        );
        const body = {
          vendorId: vendorId.get(vendor),
          storeId: storeIds[0],
          purchaseDate: day,
          vendorInvoiceNo: `INV-${between(10000, 99999)}`,
          ...(usd ? { currency: 'USD', exchangeRate: rate.toFixed(4) } : {}),
          lines: lines.map((l) => ({ itemId: itemId[l.i], qty: String(l.q), unitPrice: unitPrice(l.i) })),
          costs: usd
            ? [
                {
                  kind: 'freight',
                  description: 'Sea and land freight',
                  amount: money(goodsEtb.times('0.08')),
                  method: 'by_value',
                },
                {
                  kind: 'customs',
                  description: 'Duty and clearing',
                  amount: money(goodsEtb.times('0.05')),
                  method: 'by_value',
                },
              ]
            : chance(0.3)
              ? [
                  {
                    kind: 'freight',
                    description: 'Truck to warehouse',
                    amount: money(goodsEtb.times('0.015').plus(500)),
                    method: 'by_qty',
                  },
                ]
              : [],
        };
        const p = (await api('POST', '/api/purchases', body)).purchase;
        const posted = (await api('POST', `/api/purchases/${p.id}/post`, {})).purchase;
        counts.purchases++;
        for (const l of lines) onHand[0]![l.i]! += l.q;
        // Imports and about a third of local purchases are paid on the day; the rest 20-50 days later.
        const payNow = usd || chance(0.35);
        if (new D(posted.outstanding).gt(0))
          vendorPays.push({
            id: p.id,
            partyId: vendorId.get(vendor)!,
            due: payNow ? day : addDays(day, between(20, 50)),
            amount: 'all',
            refetch: false,
          });
        recentPurchases.push({
          id: p.id,
          date: day,
          vendor,
          lines: (posted.lines as { id: string; qty: string; item: { id: string } }[]).map((l) => ({
            lineId: l.id,
            item: itemId.indexOf(l.item.id),
            qty: Number(l.qty),
          })),
        });
      }
    }

    // Tuesdays and Fridays: top up the shops from the warehouse.
    if (dow === 2 || dow === 5) {
      for (let s = 1; s < STORES.length; s++) {
        const lines: [number, number][] = [];
        ITEMS.forEach((it, i) => {
          if (it.dead) return;
          if (onHand[s]![i]! >= shopMin(s, i, day)) return;
          const q = Math.min(shopTarget(s, i, day) - onHand[s]![i]!, onHand[0]![i]! - 1);
          if (q > 0) lines.push([i, q]);
        });
        if (lines.length === 0) continue;
        const t = (
          await api('POST', '/api/transfers', {
            fromStoreId: storeIds[0],
            toStoreId: storeIds[s],
            transferDate: day,
            ...(s === 3 ? { extraCost: '1800.00', extraCostNote: 'Truck to Adama' } : {}),
            lines: lines.map(([i, q]) => ({ itemId: itemId[i], qty: String(q) })),
          })
        ).transfer.id;
        await api('POST', `/api/transfers/${t}/dispatch`, {});
        for (const [i, q] of lines) onHand[0]![i]! -= q;
        counts.transfers++;
        if (s === 3 && addDays(day, 1) <= TODAY)
          pendingReceive.push({ id: t, store: s, lines, on: addDays(day, 1) });
        else if (s !== 3) {
          await api('POST', `/api/transfers/${t}/receive`, { receivedDate: day });
          for (const [i, q] of lines) onHand[s]![i]! += q;
        }
      }
    }

    // Sales.
    for (let k = 0; k < (saleDays.get(day) ?? 0); k++) {
      const s = pickWeighted([0, 1, 2, 3], (x) => STORES[x]!.share)!;
      const local = customers.filter((c) => c.home === s);
      const named = s === 0 || chance(0.45);
      const cust = named && local.length > 0 ? pick(local) : undefined;
      const credit = cust !== undefined && chance(s === 0 ? 0.7 : 0.3);
      const nLines = s === 0 ? between(1, 5) : between(1, 3);
      const used = new Set<number>();
      const lines: { i: number; q: number }[] = [];
      for (let n = 0; n < nLines * 3 && lines.length < nLines; n++) {
        const i = pickWeighted(
          ITEMS.map((_, x) => x),
          (x) => (used.has(x) || onHand[s]![x]! < 1 ? 0 : ITEMS[x]!.weight * seasonOf(ITEMS[x]!, day)),
        );
        if (i === undefined) break;
        used.add(i);
        const it = ITEMS[i]!;
        const want =
          it.wq * STORES[s]!.factor * trend(day) * seasonOf(it, day) * (cust?.size ?? 0.5) * (0.5 + rnd());
        const q = Math.min(onHand[s]![i]!, Math.max(1, Math.round(want)));
        lines.push({ i, q });
      }
      if (lines.length === 0) continue; // the store is empty (does not happen with the stock rules above)
      const sale = (
        await api('POST', '/api/sales', {
          customerId: cust?.id ?? walkIn,
          storeId: storeIds[s],
          saleDate: day,
          paymentType: credit ? 'credit' : 'cash',
          lines: lines.map((l) => ({ itemId: itemId[l.i], qty: String(l.q) })),
        })
      ).sale;
      const method = pick(['cash', 'cash', 'cash', 'mobile_money', 'bank_transfer'] as const);
      const partNow = credit && chance(0.15);
      const posted = (
        await api('POST', `/api/sales/${sale.id}/post`, {
          ...(credit ? { confirmOverLimit: true } : { payment: { method } }),
          ...(partNow
            ? { payment: { amount: money(new D(sale.grandTotal).times('0.3')), method: 'cash' } }
            : {}),
        })
      ).sale;
      for (const l of lines) onHand[s]![l.i]! -= l.q;
      counts.sales++;
      let due: OpenDoc | undefined;
      if (credit) {
        counts.credit++;
        const c = cust!;
        if (!c.neverPays || chance(0.3)) {
          const lag =
            c.payer === 'prompt' ? between(7, 30) : c.payer === 'slow' ? between(30, 75) : between(60, 130);
          if (chance(0.2)) {
            // Pays in two parts.
            const half = money(new D(posted.outstanding).div(2));
            customerPays.push({
              id: sale.id,
              partyId: c.id,
              due: addDays(day, Math.ceil(lag / 2)),
              amount: new D(half),
              refetch: false,
            });
          }
          due = { id: sale.id, partyId: c.id, due: addDays(day, lag), amount: 'all', refetch: false };
          customerPays.push(due);
        }
        recentCreditSales.push({
          id: sale.id,
          date: day,
          store: s,
          due,
          lines: (posted.lines as { id: string; qty: string; item: { id: string } }[]).map((l) => ({
            lineId: l.id,
            item: itemId.indexOf(l.item.id),
            qty: Number(l.qty),
          })),
        });
      }
    }

    // A customer brings goods back now and then (about 1 in 20 credit sales, within 2-10 days).
    for (const cs of recentCreditSales.filter((x) => daysBetween(x.date, day) === 5)) {
      if (!chance(1 / 20)) continue;
      const l = pick(cs.lines);
      const q = Math.max(1, Math.floor(l.qty / 4));
      const restock = chance(0.7);
      const r = (
        await api('POST', '/api/sales-returns', {
          saleId: cs.id,
          returnDate: day,
          note: restock ? 'Customer changed order' : 'Damaged on delivery',
          lines: [{ saleLineId: l.lineId, qty: String(q), restock }],
        })
      ).salesReturn.id;
      await api('POST', `/api/sales-returns/${r}/post`, {});
      if (restock) onHand[cs.store]![l.item]! += q;
      for (const p of customerPays) if (p.id === cs.id) p.refetch = true;
      counts.salesReturns++;
    }
    recentCreditSales.splice(
      0,
      recentCreditSales.length,
      ...recentCreditSales.filter((x) => daysBetween(x.date, day) < 5),
    );

    // Returns to vendors: a few damaged pieces found two days after a delivery.
    for (const p of recentPurchases.filter((x) => daysBetween(x.date, day) === 2)) {
      if (!chance(0.06)) continue;
      const l = p.lines.find((x) => x.qty >= 10 && onHand[0]![x.item]! >= 2);
      if (!l) continue;
      const q = Math.min(between(1, 3), onHand[0]![l.item]! - 1);
      const r = (
        await api('POST', '/api/purchase-returns', {
          vendorId: vendorId.get(p.vendor),
          storeId: storeIds[0],
          returnDate: day,
          purchaseId: p.id,
          note: 'Damaged in transport',
          lines: [{ itemId: itemId[l.item], qty: String(q), purchaseLineId: l.lineId }],
        })
      ).purchaseReturn?.id;
      if (r) {
        await api('POST', `/api/purchase-returns/${r}/post`, {});
        onHand[0]![l.item]! -= q;
        for (const vp of vendorPays) if (vp.id === p.id) vp.refetch = true;
        counts.purchaseReturns++;
      }
    }
    recentPurchases.splice(
      0,
      recentPurchases.length,
      ...recentPurchases.filter((x) => daysBetween(x.date, day) < 2),
    );

    // Last day of the month: stock count in each store finds a little damage or loss.
    if (addDays(day, 1).endsWith('-01') || day === TODAY) {
      for (let s = 0; s < STORES.length; s++) {
        const candidates = ITEMS.map((_, i) => i).filter((i) => onHand[s]![i]! >= 5);
        if (candidates.length === 0 || !chance(0.8)) continue;
        const lines = [...new Set([pick(candidates), pick(candidates)])].map((i) => ({
          i,
          q: between(1, 2),
        }));
        const reason = chance(0.5) ? 'damage' : 'count';
        const adj = (
          await api('POST', '/api/adjustments', {
            storeId: storeIds[s],
            adjustmentDate: day,
            reason,
            note: reason === 'damage' ? 'Found damaged at month-end count' : 'Month-end count difference',
            lines: lines.map((l) => ({ itemId: itemId[l.i], qtyDelta: `-${l.q}` })),
          })
        ).adjustment.id;
        await api('POST', `/api/adjustments/${adj}/post`, {});
        for (const l of lines) onHand[s]![l.i]! -= l.q;
        counts.adjustments++;
      }
    }

    // Payments due today.
    await payDue(day, customerPays, 'in', '/api/sales/');
    await payDue(day, vendorPays, 'out', '/api/purchases/');

    if (day.endsWith('-01') || day === TODAY)
      console.log(
        `${day}: ${counts.sales} sales, ${counts.purchases} purchases, ${counts.transfers} transfers, ${calls} API calls`,
      );
  }

  // Open purchase orders for the deliveries widget.
  for (const vendor of [V.grain, V.cement, V.phones]) {
    const usd = USD_VENDORS.has(vendor);
    const items = ITEMS.map((it, i) => ({ it, i }))
      .filter((x) => x.it.vendor === vendor && !x.it.dead)
      .slice(0, 4);
    const po = (
      await api('POST', '/api/purchase-orders', {
        vendorId: vendorId.get(vendor),
        orderDate: addDays(TODAY, -between(1, 5)),
        expectedDeliveryDate: addDays(TODAY, between(2, 12)),
        deliverToStoreId: storeIds[0],
        ...(usd ? { currency: 'USD', exchangeRate: '155.0000' } : {}),
        lines: items.map((x) => ({
          itemId: itemId[x.i],
          qty: String(Math.ceil(whTarget(x.i, TODAY) / 2)),
          unitPrice: usd ? new D(costOn(x.it, TODAY)).times('0.88').div(155).toFixed(2) : costOn(x.it, TODAY),
        })),
      })
    ).order.id;
    await api('POST', `/api/purchase-orders/${po}/send`, {});
  }

  await api('PATCH', '/api/settings/stock', { backdateWindowDays: oldWindow });

  // Check: the server's stock per store equals the simulation.
  for (let s = 0; s < STORES.length; s++) {
    const rows = (await api('GET', `/api/stock/on-hand?storeId=${storeIds[s]}&limit=1000`)).rows as {
      item: { id: string };
      qty: string;
    }[];
    const server = new Map(rows.map((r) => [r.item.id, Number(r.qty)]));
    const off = ITEMS.map((_, i) => i).filter((i) => (server.get(itemId[i]!) ?? 0) !== onHand[s]![i]!);
    console.log(
      `${STORES[s]!.name}: ${off.length === 0 ? 'stock matches' : `${off.length} items differ from the simulation`}`,
    );
  }

  console.log(JSON.stringify(counts));
  console.log(`${calls} API calls. Sign in at http://localhost:3000/login as ${EMAIL} / ${PASSWORD} (Sample Trading PLC)`);
}

async function payDue(day: string, list: OpenDoc[], direction: 'in' | 'out', docUrl: string) {
  const due = list.filter((p) => p.due === day);
  for (const p of due) {
    let owed: Dec | undefined;
    if (p.amount === 'all' || p.refetch) {
      const reply = await api('GET', `${docUrl}${p.id}`);
      owed = new D((direction === 'in' ? reply.sale : reply.purchase).outstanding);
    }
    const amount = p.amount === 'all' ? owed! : owed ? D.min(p.amount, owed) : p.amount;
    if (amount.lte(0)) continue;
    await api('POST', '/api/payments', {
      direction,
      partyId: p.partyId,
      date: day,
      amount: money(amount),
      method:
        direction === 'out'
          ? 'bank_transfer'
          : pick([
              'bank_transfer',
              'bank_transfer',
              'bank_transfer',
              'cheque',
              'mobile_money',
              'cash',
            ] as const),
      reference: `TRF-${between(100000, 999999)}`,
      allocations: [{ docId: p.id, amount: money(amount) }],
    });
    if (direction === 'in') counts.payIn++;
    else counts.payOut++;
  }
  list.splice(0, list.length, ...list.filter((p) => p.due !== day));
}

try {
  await main();
} finally {
  await db.destroy();
  await platform.destroy();
}
