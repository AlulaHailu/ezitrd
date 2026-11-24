# Phase 4 — Selling & money: report

Sessions 11–12 (2026-11-24). Session 11 built the engine part (committed as 29c7445). Session 12 built the API, the
web screens and the browser tests. No new migration in session 12.

## What was built

**API (session 12)**
- `apps/api/src/routes/sales.ts`: sales list / get / create / edit / post / discard; customer price lookup
  (`GET /api/customers/:id/prices`). Price rules D-118; credit control via the engine (`confirmOverLimit`,
  override from `sales.override_credit_limit`); payment at posting; COGS and margin only with `reports.cost_margin`.
- `apps/api/src/routes/sales-returns.ts`: customer returns against one posted sale (create from the sale, edit,
  post, discard); shows what can still be returned per line.
- `apps/api/src/routes/payments.ts`: list (filter in/out), get, record with allocations, allocate later, void with
  a reason.
- `apps/api/src/routes/receivables.ts`: `/api/receivables`, `/api/payables` (aging as of a date, with totals),
  statements per customer / vendor, open items for the payment form, Settings → Sales (credit-limit mode).
- Shared zod: `packages/shared/src/sales.ts`.

**Web (session 12)**
- `/sales` (list), `/sales/new` and `/sales/<id>`: form with the customer's prices (read-only without
  `sales.override_price`), tax column only when tax is on, payment at posting, credit-limit warning dialog;
  posted view with totals, tax per rate, paid / credited / still owed, cost and margin (only with
  `reports.cost_margin`), payments and returns, buttons "Print invoice", "Return goods", "Record payment".
- `/sales/<id>/print` invoice and `/purchase-orders/<id>/print`, both marked "Layout not verified" (Q15).
- `/sales-returns` and `/sales-returns/<id>` (started from a sale; back on the shelf or damaged).
- `/payments`, `/payments/new` (allocation prefilled oldest first, rest on account), `/payments/<id>` (allocate
  what is on account, void).
- `/receivables`, `/payables` (aging), `/statement?kind=&id=` (printable). "Statement" links on the customer and
  vendor lists; "Record payment" on posted purchases that are not paid.
- Settings → Sales (warn / block). Nav: Sales, Customer returns, Payments, Receivables, Payables.

## Acceptance criteria (docs/07)

| Criterion | Status | Evidence |
|---|---|---|
| T7, T8 pass | Pass | `packages/stock-engine/test/engine.int.test.ts`, `money.int.test.ts` (session 11) |
| Aging buckets correct against hand-computed fixtures | Pass | `money.int.test.ts` (session 11); API: `apps/api/test/sales.int.test.ts` (current vs 1–30 days at +45 days, totals = balance) |
| Credit-limit warn and block modes work | Pass | engine tests; API test (warn → confirm; block → seller refused, admin overrides); browser test (warning dialog → Post anyway; Settings → Sales) |
| Tax-off tenants show no tax UI and no tax rows | Pass | API test (tax rate on a line refused, no `document_tax_line` rows); browser test (no Tax column); tax on: VAT 15 % → 45.00 on 300.00 |
| Margin hidden without `reports.cost_margin` (API omits fields) | Pass | API test (sales role: no `cogsTotal`, `margin`, line `cogs`); browser test (admin sees cost and margin) |

## Tests

- New: `apps/api/test/sales.int.test.ts` (26 tests), `e2e/sales.e2e.ts` (9 browser steps).
- Tenancy suite (`api.tenancy.test.ts`): every new route is covered by the generated suites (token from A on B's
  host, B ids in URLs, list leaks with search, role matrix); 12 new body-reference cases (B customer, store, item,
  tax rate, sale, sale line, vendor, purchase, allocation of an A payment to a B sale); receivables / payables
  count only A; customer prices for B items return nothing. Phase 4 tables added to the B snapshot.
- Property test: random sales returns (restock / damaged, over-returns refused), customer payments (record with
  allocation, over-allocation refused, void) and credit sales added; new invariants: sale paid / credited totals
  equal their sources, no payment allocates more than its amount, no return applies more than its credit.
- Totals at the end of session 12: lint, typecheck and 1141 unit/integration tests pass locally (PG18); `e2e/sales.e2e.ts` 9/9. The full browser run followed in session 13 (below).

## Session 13 (2026-11-24): full browser run and fixes

- First full run of all 34 browser tests after session 12: 31 passed, 1 failed, 2 not run. Cause: the test was signed
  out because `POST /api/auth/refresh` returned **429** (limit 60/min per IP; every full page load refreshes, and
  the suite makes more than 60 loads a minute from one IP). The same would happen to a busy shop whose staff share one
  internet connection. Fixed (D-122): limit 300/min per IP; the browser waits for `Retry-After` (max 10 s) and
  retries once instead of signing the user out. API test added (`auth.int.test.ts`: 300 pass, the 301st is 429).
- Cosmetic: tax rates, exchange rates and purchase / order unit prices no longer show every stored decimal
  (`15.0000%` → `15%`, `8.5000` → `8.50`, `8.5050` stays `8.505`). New helpers `trimDec` / `fmtDec` in
  `apps/web/src/lib/ui.tsx` (string operations only, no rounding), unit test `ui.test.ts`. The PO print page cut
  4-decimal unit prices to 2 (8.5050 showed as 8.50); it now shows them in full. Unit costs keep 4 decimals on purpose.
- After the fixes: **all 34 browser tests pass**, 1145 unit/integration tests, lint and typecheck pass locally (PG18).

## Session 13, continued: owner answered the tax questions

- Q12 withholding resolved (D-123); input-VAT recovery D-114a; Q15 invoice printing deferred by the owner.
- Engine built test first: migration 0015, `recordWithholding`, `withholdingSummary`, `vatSummary` (6 tests in `money.int.test.ts`). 1151 tests pass.
- **Not built yet:** API routes, screens and browser test for withholding receipts and the tax summary (see CLAUDE.md "Next session").

## Session 14 (2026-11-24): withholding receipts and the tax summary on screens — Phase 4 closed

**API**
- `apps/api/src/routes/withholding.ts` (new): `POST /api/withholdings` (`payments.record`; direction, docId, date,
  taxRateId, receiptNo, optional amount; ids checked against the tenant, B ids → 400), `GET /api/reports/tax?from&to`
  (`reports.view`; VAT output / input / net and withholding claimable / owed with the receipts), and
  `withholdingInfo()` used by the sale and purchase views (live receipt, may record, suggested, base × rate per rate).
- `PATCH /api/settings/tax` now also takes `withholdingAgent` and `withholdingGoodsThreshold` (all fields optional,
  audited before/after); `GET /api/tax-rates` returns them. Customers: `withholdsTax`.
- Purchases: lines take `taxRateId` (omitted = item's rate); the purchase view now returns tax per line, `taxLines`,
  `taxTotal`, `creditedTotal`, `outstanding`, `payments` and `withholding`. Sale view: `withholding`, payment
  `reference`. Payment detail: `withholding: { base, ratePct }`.
- Engine: a vendor receipt (`out`) is refused unless `withholding_agent` is on (D-124, test first).

**Web**
- Posted sale and purchase: "Withholding" card (suggestion text above the threshold, "Record withholding receipt"
  with rate, amount prefilled from the server, receipt number, date; afterwards the receipt with a link to the
  payment). Purchase view: VAT per rate, credited, still owed, payments list.
- Purchase form: Tax column while tax is on (Item's tax / No tax / rate).
- Settings → Tax: "We withhold tax from vendors", suggestion threshold. Customer form: "Withholds tax from us"
  (only while tax is on). Payment page: receipt number, rate and base. Payment forms no longer list "Withholding".
- `/tax-summary` (new; menu entry only while tax is on): period, VAT (sales, returns, output; purchases, returns,
  input; to pay or carried forward), withholding totals and receipts, Print.

**Tests**
- `apps/api/test/withholding.int.test.ts` (9): settings + audit + permission, customer flag, purchase line tax,
  suggestion above / at the threshold and for a customer that does not withhold, recording in (sales user) and out
  (agent only), one live receipt (409), payment form refuses the method, typed amount and validation, tax off, tax
  summary checked against the database, permissions.
- Tenancy suite: 4 new body cases (B tax rate on a purchase line; withholding on a B sale, a B purchase, with a B
  tax rate); the tax summary of A does not move when B records a receipt; the "no report endpoints" guard now lists
  covered report routes explicitly.
- `e2e/withholding.e2e.ts` (6 browser steps): settings, customer, sale 25,000 + VAT → receipt 750 → still owed
  28,000, payment page, purchase 30,000 + VAT 4,500 → our receipt 900 → still owed 33,600, Tax summary (output 3,750,
  input 4,500, input higher by 750; 750 to claim, 900 to pay over), tax off hides card and menu entry.
- Totals: lint, typecheck, **1178 unit/integration tests**, **40/40 browser tests** pass locally (PG18).

**Phase 4 acceptance:** all criteria in the table above pass, and the remaining Phase 4 item from the roadmap
("optional tax lines and withholding when enabled") is now built. **Phase 4 is closed**, with the open items below.

## Decisions made by Claude (owner may overrule)

D-118 (sale prices), D-119 (Phase 4 API shape and permissions), D-120 (Phase 4 screens), D-121 (print pages), D-122 (refresh rate limit), D-123 (withholding receipts), D-124 (withholding and tax summary wiring).

## Open — needs the owner or a local accountant

1. **D-123** per-invoice vs per-contract threshold, and VAT withholding, still to confirm with an accountant.
2. **D-114 / D-114a** whether VAT per rate on the summed base (rounded half-up) matches Ethiopian rules.
3. **Q15** legal invoice layout (TIN lines, wording, numbering text, e-invoice IRN / QR).
4. ~~D-125 returns to vendors carry no VAT yet.~~ Built in session 15 (see below).

## Known limits (not bugs)

- Prices on a sale are the default or customer-group price; dated price lists come later (D-23).
- No refunds to customers in R1: return credit stays on account (D-115).
- Aging "as of" a past date uses today's allocations (D-117).

## Session 15 (2026-11-24): the last two Phase 4 items

**D-126 default tax rates (owner's decision), test first.** Migration 0016 adds `platform_tax_default` (VAT 15 %,
Withholding 3 %; data, not code; the app role may only read it). Turning tax on (`PATCH /api/settings/tax`) copies a
default into the tenant's own rates for each kind it has no rate of yet (active or not), audited as
`tax_rate.create_default`; the reply lists `addedRates`. Off and on again adds nothing; a deactivated or edited
default is never put back; other tenants are untouched; a name clash with an existing rate is skipped. Settings
shows "Tax turned on. Default rates added: VAT 15%, Withholding 3%." and the help text now says the defaults exist.

**D-125 VAT on returns to vendors, test first.** Migration 0017 (`purchase_return.subtotal/tax_total`,
`purchase_return_line.tax_rate_id/tax_amount`, CHECK credit = subtotal + tax). `postPurchaseReturn` adds VAT on
each line's goods credit at the percentage copied on the purchase that made the batch, writes `document_tax_line`
(`purchase_return`), and the credit with VAT settles the purchase. The tax summary's "less VAT on returns to vendors"
is now real; cancelling the return takes it out again. The posted return page shows goods credit, VAT per rate
("as on the purchase") and the credit from the vendor.

**Tests added:** API 4 (defaults: copy once + audit, edits kept + other tenant, existing kind / name clash, app role
read-only) + 1 (return with VAT through the API; tax summary hand check now subtracts returns); engine 4 (copied
rate after a rate edit and tax off, summary and cancel; typed credit + untaxed opening batch; purchase posted with
tax off; mixed percentages refused); browser: defaults notice and rows, sale/purchase now use the default "VAT 15%",
new step "return to the vendor carries the purchase VAT" (credit 1,150; input VAT 4,650; input higher by 900).

**Totals (session 15):** lint, typecheck, **1187 unit/integration tests**, **41/41 browser tests** pass locally
(PG18). D-125 DECIDED (Claude); D-126 built. Nothing from Phase 4 is left open except the accountant/legal items
above (D-123 thresholds, D-114 rounding, Q15 invoice layout).
