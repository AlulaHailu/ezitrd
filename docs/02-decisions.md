# 02 — Decision log

Status: **DECIDED** = owner chose it. **PROPOSED** = Claude's recommendation, owner has not objected but not explicitly confirmed. **OPEN** = unresolved. Do not change DECIDED items without asking.

## Product and market
| ID | Decision | Status |
|---|---|---|
| D-01 | First target market: wholesalers / importers | DECIDED |
| D-02 | MVP = core trade flow + tax toggle + in-app/email reminders (R1) | DECIDED |
| D-03 | Release split: R1 / R1.1 (SMS, seasonality, e-invoice) / Later (POS, Amharic, barcode, portal, price lists) | PROPOSED |
| D-04 | English UI; Ethiopian calendar display/entry option, stored as Gregorian | DECIDED |
| D-05 | Base currency ETB; foreign currency on purchases with entered rate | DECIDED |

## Multi-tenancy and security
| ID | Decision | Status |
|---|---|---|
| D-10 | One shared PostgreSQL DB, `tenant_id` on every row, Row-Level Security | DECIDED |
| D-11 | RLS `ENABLE` + `FORCE`; app role is non-owner, NOBYPASSRLS; fail-closed policy | PROPOSED (hardening of D-10) |
| D-12 | Tenant identified by subdomain (`abc.ezitrd.com`); wildcard DNS + TLS; reserved-subdomain list | DECIDED |
| D-13 | Roles: Admin, Manager, Storekeeper, Sales, Viewer; adjustable permissions; Admin has all; optional store restriction | DECIDED (presets DECIDED 2026-11-23, Q17) |
| D-14 | Each tenant has one or more Admin users plus multiple other users. At least one active Admin always (Q10, enforced with row locks) | DECIDED |
| D-15 | Cross-tenant access returns 404; automated cross-tenant tests mandatory | PROPOSED |
| D-16 | UUID primary keys; composite FK `(tenant_id, x_id)` to stop cross-tenant references | PROPOSED |
| D-17 | Self-signup with trial; workspace created only after email confirmation (`pending_signup`), bot protection, rate limits, trial limits enforced in API | DECIDED (confirm-first order from mockup, PROPOSED) |
| D-18 | Tenant lifecycle Trial → Active → Grace → Read-only → Closed | PROPOSED |

## Catalog
| ID | Decision | Status |
|---|---|---|
| D-20 | Unlimited-depth categories; attribute templates inherited down the tree | DECIDED |
| D-21 | Cost is not an item attribute; derived from batches | DECIDED (consequence of D-30) |
| D-22 | Per-item units of measure with conversion to base unit | PROPOSED |
| D-23 | Default price + customer-group prices; dated price lists later | DECIDED |

## Inventory and costing
| ID | Decision | Status |
|---|---|---|
| D-30 | **FIFO costing with batch tracking** | DECIDED |
| D-31 | Landed cost: purchase additional costs allocated to lines (default by value) | DECIDED (method default PROPOSED) |
| D-32 | Append-only `stock_movement` ledger; `stock_balance` derived/maintained in same transaction | PROPOSED |
| D-33 | Transfer creates child batch: cost = source cost + transfer cost/qty; keeps original received_date | DECIDED (Claude, D-97) |
| D-34 | Customer return creates new batch at original batch cost; keeps original received_date | PROPOSED |
| D-35 | Negative stock blocked in R1; no toggle in the UI; app role cannot change `tenant.allow_negative_stock` (0009). Column stays reserved (Q18) | DECIDED 2026-11-23 |
| D-36 | Backdating window 7 days default + period lock | PROPOSED (**7 is ESTIMATED**) |
| D-37 | Orders have no stock effect; purchase receipt is the only way vendor stock increases; partial deliveries each become a purchase | DECIDED |

## Money and tax
| ID | Decision | Status |
|---|---|---|
| D-40 | Payments are their own object with allocations; partial/full/loan supported | DECIDED (object model PROPOSED) |
| D-41 | Credit control: limit + due dates + aging; tenant setting warn vs block | DECIDED |
| D-42 | Tax off by default; tenant setting enables VAT/withholding/other; no hardcoded rates | DECIDED |
| D-43 | E-invoice (Directive 1142/2026, IRN + QR via ERCA/MoR registration system) deferred; hooks built now | PROPOSED |

## Reminders and dashboard
| ID | Decision | Status |
|---|---|---|
| D-50 | Reminders: in-app + email (daily digest, per mockup) in R1, SMS in R1.1 | DECIDED (SMS timing PROPOSED) |
| D-51 | Role-based dashboards; one role can do everything for solo businesses | DECIDED |

## Stack and hosting
| ID | Decision | Status |
|---|---|---|
| D-60 | TypeScript: Next.js + Node API + PostgreSQL | DECIDED |
| D-61 | Monorepo (apps/web, apps/api, packages/db, packages/shared; stock-engine from Phase 3); pnpm; TypeScript 6 strict; Fastify 5; Kysely (withTenant gives a typed Kysely trx, same semantics as docs/05); Vitest on a REAL PostgreSQL (local PG18, CI PG16; Testcontainers later when Docker is available); Argon2id; decimal.js; Next.js 16; plain CSS from the mockups | DECIDED 2026-11-23 |
| D-62 | Local Ethiopian data-centre hosting; backups 3-2-1, off-site, PITR, monthly restore drills | DECIDED (provider NOT researched) |
| D-63 | Integrated online payment for subscriptions from day 1, manual activation as fallback | DECIDED (gateway NOT verified) |
| D-64 | SMS through a local provider, metered | PROPOSED (provider NOT researched) |

## Phase 1 additions (2026-11-23)
| ID | Decision | Status |
|---|---|---|
| D-80 | Default seeds per tenant: Main store + Walk-in customer (Q16) | DECIDED |
| D-81 | Code in private GitHub repo with Actions CI (migrate, RLS lint, types-up-to-date, lint, typecheck, tests, audit) | DECIDED |
| D-82 | New users join by emailed invite and choose their own password; Admins never set passwords | PROPOSED |
| D-83 | Auth parameters: access token 15 min; **idle timeout 15 min** (no user activity → signed out, sign-in prompt, 1-minute warning first), enforced on the server; **no daily/absolute limit**; refresh cookie is a browser-session cookie (closing the browser ends the session; replaces the 14-day refresh); invite 72 h; reset 30 min; lockout after 5 failures (1→60 min); password 10–128 chars. Owner: "important business information, so strict". Idle timeout **built** 2026-11-23 (session 3): migration 0010, `sid` in the access token, server check on every request, heartbeat after real input only, refresh is not activity; how it works in docs/05 §2. Refresh-row backstop `expires_at` 24 h is PROPOSED | DECIDED 2026-11-23 |
| D-84 | Migration bookkeeping in schema `ezitrd_meta` (not `public`, which the app role can write) | DECIDED |
| D-85 | Dev email: Mailpit v1.33.1 (single .exe in `~/tools/mailpit`, bound to 127.0.0.1, SMTP :1025, inbox at `http://localhost:8025`), `MAIL_TRANSPORT=smtp` in `.env`. Console transport stays available. Production email provider still OPEN | DECIDED 2026-11-23 |
| D-86 | Item moves to another category: attribute values the new category does not define are **kept but hidden** (not shown on screens, reports or exports); moving back restores them. Values for attributes both categories share stay visible and unchanged (Q9) | DECIDED 2026-11-23 |

## Phase 2 additions (2026-11-23, session 4 — all PROPOSED, owner to confirm)
| ID | Decision | Status |
|---|---|---|
| D-87 | Phase 2 permission mapping (no new keys): units of measure under `items.manage`; categories and attribute definitions under `categories.manage`; tax rates and the tax on/off switch under `settings.manage`; customer groups under `customers.manage`. Reading units, categories and tax rates needs `items.view`; reading customer groups needs `customers.view`. Group prices are set on the item (`items.manage`) | DECIDED (Claude, owner delegated 2026-11-23) |
| D-88 | Attribute rules: a name may appear only once on any root-to-leaf path (case-insensitive), checked on create, rename and category move; data type is fixed after creation; an attribute can be deleted only while no item has a value for it (hidden values included); removing a select option leaves existing values as they are. Moving a **category** treats its items like D-86. Moving an item into a category with a required attribute needs that value in the same request | DECIDED (Claude, owner delegated 2026-11-23) |
| D-89 | CSV import (items, vendors, customers): every row checked, errors reported per line, **all or nothing**; dry run is the default; import only **creates** (an existing SKU is an error); max 5,000 rows per file (**ESTIMATED**); items take `attr:<name>` columns and the category as a full path (`Electronics > Mobile > Screen`) or a unique name; categories, units and groups must already exist; no thousands separators in numbers | DECIDED (Claude, owner delegated 2026-11-23) |
| D-90 | Tax off (D-42) at API level: `/api/tax-rates` returns no rates, new rates and item tax rates are refused, `/api/me` returns `taxEnabled` so the UI hides everything. Turning tax off keeps rates and item links (ignored until on again). Rates are deactivated, never deleted | DECIDED (Claude, owner delegated 2026-11-23) |
| D-91 | Catalog guards: at least one active store; a store holding stock cannot be deactivated; an item's base unit cannot change once it has stock movements; the base unit cannot also be an alternative unit; customer-group names unique ignoring case; stores, units, categories, items, vendors, customers and groups are never hard-deleted (deactivate or rename) | DECIDED (Claude, owner delegated 2026-11-23) |

## Phase 3 additions (2026-11-23, session 6 — DECIDED (Claude, owner delegated); owner may overrule)
| ID | Decision | Status |
|---|---|---|
| D-92 | Posting dates (refines D-36, closes Q6): refused when on/before `period_locked_until`, older than `today − backdate_window_days`, or **in the future** (tenant time zone). **No per-posting override in R1**: an Admin who must post an older date widens `backdate_window_days` in Settings (audited), posts, and sets it back. Error `DATE_NOT_ALLOWED` with `reason` = `period_locked` / `before_backdate_window` / `future_date` / `before_dispatch`. Cancelling an in-transit transfer is dated today. Reason: simplest rule that keeps an audit trail; no new permission key. | DECIDED (Claude) |
| D-93 | Additional cost `manual` allocation: the user types an amount per purchase line (`purchase_additional_cost_line`, migration 0011); posting is refused unless they add up exactly to the cost. `by_value` with all-zero line values falls back to `by_qty`. | DECIDED (Claude) |
| D-94 | Purchase return credit: `credit_amount` NULL on the draft = default **qty × unit_price_base** of the purchase line that created the batch (goods price, T13); a batch not created by a purchase (opening, adjustment, transfer child) defaults to qty × batch unit cost. The user may type another amount. The returned batch must hold the stock in the return's store. | DECIDED (Claude) |
| D-95 | Idempotency (`idempotency_key`, migration 0011): key per (tenant, user), 8–200 chars; the row is written **in the same transaction** as the operation, so a failed operation leaves no key and a concurrent duplicate waits, then replays the stored status/body; same key with a different body → 422. Purge after 24 h (**ESTIMATED**, job not built). Middleware is built with the Phase 3 API. | DECIDED (Claude) |
| D-96 | Purchase tax lines are built in Phase 4 together with sale tax; Phase 3 posts purchases with `tax_total = 0` (tax is off by default anyway). | DECIDED (Claude) |
| D-97 | Transfer cost is allocated **by quantity** over the consumed source slices (closes Q8; D-33 confirmed). Child batch number = parent number + `-n`, numbered per parent under an advisory lock. | DECIDED (Claude) |
| D-98 | Every document line table has `line_no` (migration 0011); lines are read in `(line_no, id)` order, which is also the tie order for allocations. A payment entered with a purchase may not exceed the vendor payable (money on account comes with Phase 4 payments). Posting a purchase against a PO requires the PO to be open (draft/sent/partially received), the same vendor, and order lines of that PO with the same item. | DECIDED (Claude) |
| D-99 | `postSale` exists in the engine from Phase 3 for the FIFO, rollback and concurrency tests: stock, COGS, totals and number only. Credit control, tax lines and payment at sale are Phase 4. Serialization/deadlock errors (40001/40P01) are retried up to 3 times around the **whole** transaction (`withStockRetry`). | DECIDED (Claude) |
| D-100 | Cost visibility in Phase 3 (docs/05 §3 `reports.cost_margin`): without it the API **omits** landed unit cost, allocated additional cost, batch unit cost, movement unit cost, transfer costs and stock value; `/api/stock/valuation` requires it. A document still shows the prices and amounts typed on it (purchase prices, additional costs, the unit cost typed for opening stock), because the user entered them. Recording a payment together with a purchase also needs `payments.record`. | DECIDED (Claude) |
| D-101 | Discarding a draft sets it to `cancelled` (documents are never deleted). Migration 0012: "number required" now applies to **posted** documents only, and a trigger stops any change to a number once given (protects the gapless series). | DECIDED (Claude) |
| D-102 | Phase 3 API shape: every save of a draft sends and replaces **all** its lines (simple to validate; line ids change on each save). PO and transfer numbers are given when the draft is made (not part of the gapless series); purchase, adjustment and return numbers at posting. A PO can be edited while draft or sent, unless a purchase already uses its lines; cancel only before any receipt, otherwise "close short". Every id in a body is checked against the tenant (400, same for unknown and foreign ids). `Idempotency-Key` works on every signed-in POST; a duplicate that ran at the same moment and failed (unique key, or "no longer a draft") replays the stored answer. In-transit value includes the transfer extra cost (D-97). | DECIDED (Claude) |
| D-103 | Phase 3 web: the browser API client sends a fresh random `Idempotency-Key` with **every** signed-in POST (one key per call, reused by the automatic retry after a token refresh), so a double submit or a retried request never posts a document twice (D-95). `/api/auth/*` is excluded. | DECIDED (Claude) |
| D-104 | Phase 3 document forms: "Post" / "Dispatch" / "Save and mark as sent" first saves the draft, then runs the step (two requests). If the step is refused, the draft stays saved and the error is shown on it. A new document gets its own URL only after the whole action has finished, and the result message is carried to the read-only view. Prices typed in the browser are previews; the server recomputes every amount. | DECIDED (Claude) |
| D-105 | Item pickers on documents load all active items once (500 per request, at most 5,000: **ESTIMATED** enough for R1 tenants). A search-as-you-type picker replaces it if a tenant goes past that. | DECIDED (Claude) |
| D-106 | Cancelling a **posted** purchase, adjustment or purchase return (06-screens: "cancel creates reversals, with a reason"). Each movement of the document gets a reversing movement with the **same movement_type, opposite sign** and `reverses_movement_id`, dated **today** (tenant time zone, like cancelling a transfer). Migration 0013 lets the sign CHECK accept the opposite sign only on reversal rows. The document keeps its number, becomes `cancelled` and stores `cancelled_at`, `cancelled_by`, `cancel_reason`; a reason (1–500 chars) is required (DB CHECK for numbered documents). Audited. Permissions: purchases and returns `purchases.cancel`; adjustments `stock.adjust`. Same columns added to `sale` / `sales_return` for Phase 4. | DECIDED (Claude) |
| D-107 | Taking stock back out on a cancel (receipt, opening balance, increase) is allowed only while every batch the document created still holds that quantity in that store. If any of it was sold, moved or returned, the cancel is refused (409 `stock_used`, nothing written); the user records a purchase return or an adjustment instead. Putting stock back (cancelled decrease or return) always works, into the original batches. A purchase with a posted payment allocated is refused (409 `has_payment`): void the payment first (payment void comes with Phase 4). Cancelling a receipt takes its quantity off the PO lines; the PO goes back to partially received / sent; a closed or cancelled PO keeps its status. | DECIDED (Claude) |
| D-108 | A cancelled purchase return keeps its `credit_total` as history; payables count posted documents only. Cancelling a return takes its applied credit off the purchase again (D-112); return credits are never used by payment allocations in R1 (D-115). | DECIDED (Claude) |
| D-109 | Q13 Ethiopian calendar: **own converter** in `packages/shared/src/ethiopic.ts` (Julian Day Number arithmetic, Beyene-Kudlek), not an npm library. Reason: the npm options (kenat, abushakir, ethiopian-calendar-date-converter, et-cal, …) are small, niche and of unclear maintenance, and every date on every screen would pass through them; the conversion itself is ~40 lines of fixed integer maths. Tested: known anchors (new year 11/12 Sep, Pagume 5/6, Gregorian leap day) and every day 1900–2100 round-trips and advances by exactly one Ethiopian day. Storage stays Gregorian (D-04). If we later need holidays / Bahire Hasab, **kenat** is the library to look at first. Display wiring: D-110. | DECIDED (Claude) |
| D-110 | Ethiopian dates on screens (D-04 wiring). **Per tenant**, not per user: Settings → Preferences "Calendar for dates" (`tenant.calendar_pref`, `settings.manage`, audited as `settings.preferences_update`); everyone in a company sees the same dates, so printed/quoted dates agree. The sign-in / refresh payload and `/api/me` carry `calendar`, so the first screen is already right; saving refreshes the session so screens switch at once. Display: `Hidar 14, 2019` (English month names, D-04); Gregorian stays ISO `2026-11-23`. Entry: day / month / year lists (years: this year −30 … +5, widened to fit a stored value); Pagume offers 5 or 6 days; changing month/year onto a shorter Pagume moves the day to the last one; the Gregorian equivalent is shown under the lists. Timestamps show the date in the chosen calendar plus a **24-hour international clock** (the Ethiopian 6-hour clock offset is not used). The API, CSV import and storage stay Gregorian `YYYY-MM-DD` either way. One place: `apps/web/src/lib/dates.tsx` (`DateText`, `DateInput`, `fmtDate`, `fmtDateTime`). | DECIDED (Claude) |

## Phase 4 additions (2026-11-24, session 11 — DECIDED (Claude, owner delegated); owner may overrule)
| ID | Decision | Status |
|---|---|---|
| D-111 | Payments and allocations are written by `packages/stock-engine` (`payment.ts`), because a document's paid total must change in the same transaction as the payment. A document's `paid_total`, `credited_total` and `payment_status` are always **recomputed from their sources** (allocations of posted payments; applied credit of posted returns), never adjusted by +/−. DB CHECK (migration 0014): `paid_total + credited_total <= total` on posted sales and purchases. | DECIDED (Claude) |
| D-112 | Return credit and credit control. A posted return's credit first settles what its source document still owes (`credited_total` on the sale/purchase, `applied_total` on the return); the rest stays **on account**. Outstanding = total − paid − credited. Customer balance = Σ posted sales − Σ posted sales-return credits − Σ posted payments in (vendor: same with purchases, purchase returns, payments out). Credit check only when part of a sale stays unpaid: `balance + unpaid part > credit_limit` (limit 0 = no credit). Warn mode: refused with `CREDIT_LIMIT` until the user confirms. Block mode: refused unless the user confirms **and** has `sales.override_credit_limit`. The customer row is locked during the check, so two credit sales cannot both slip under the limit. Error `CREDIT_LIMIT` → HTTP 409 with `mode`, `limit`, `balance`, `unpaid`, `canOverride`. | DECIDED (Claude) |
| D-113 | Sales returns (closes Q7): every return is a credit note against **one posted sale**, each line names a line of that sale (DB CHECK on posted returns). Matching is last-consumed-first and continues across returns (a second return skips what the first matched); refused when more than sold would be returned. `restock = false` (damaged) records the matched cost but moves no stock. **Posted sales and posted sales returns are never cancelled** (CLAUDE.md e-invoice rule: corrections by credit/debit note); a wrong sale is corrected by a sales return. `sales.cancel` therefore only discards drafts; posting a return needs `returns.create`. | DECIDED (Claude) |
| D-114 | Tax mechanics when `tax_enabled` (D-42): typed prices **exclude** tax; one tax per rate on the summed base of the lines with that rate (half-up to cents), split back to the lines by largest remainder so lines add up exactly; rate and kind copied into `document_tax_line`. Tax off: no tax rows, line `tax_rate_id` cleared on posting. A sales return credits tax at the rates copied on the sale, even if rates changed or tax was switched off since. Purchase tax is owed to the vendor and is **not** part of landed cost. **Withholding** rates are refused on sale/purchase lines until Q12 is answered. **Not verified:** that per-rate rounding matches Ethiopian invoice rules (Q15) and that input VAT is recoverable for every tenant (assumes VAT-registered buyers) — ask a local accountant before the beta. | DECIDED (Claude), legal points OPEN |
| D-114a | Input-VAT recovery (owner, 2026-11-24): the business reports to the government and deducts input VAT (purchases) from output VAT (sales). Engine `vatSummary(period)`: output = VAT of posted sales − posted customer returns; input = VAT of posted purchases − posted vendor returns; net = output − input, by document date, cancelled documents excluded. Per-rate rounding (half-up on the summed base) is unchanged; still to confirm with an accountant. | DECIDED (owner) |
| D-115 | Payments: allocations go only to posted documents of the **same party** (in: customer sales; out: vendor purchases), each > 0 and ≤ what the document owes, together ≤ the payment; the rest stays on account and can be allocated later. Payment dates follow the posting date rules (D-92). A cash sale is paid in full at posting (method defaults to cash; a typed amount must equal the total); a credit sale may take a part payment at posting. No refunds to customers in R1 (credit stays on account). `payment_allocation.sales_return_id` / `purchase_return_id` stay unused in R1. | DECIDED (Claude) |
| D-116 | Payment void: reason (1–500 chars) required; status `void` + `voided_at/by`, `void_reason` (migration 0014); allocations stay as history but stop counting, so the documents owe that money again; refused when the payment date is in a locked period; audited. A purchase can be cancelled once its payments are voided (D-107). | DECIDED (Claude) |
| D-117 | Aging and statements: buckets current (not yet due) / 1–30 / 31–60 / 61–90 / 90+ days past due; due date = `due_date`, else the document date. Money not tied to a document (unallocated payments, unapplied return credit) is a separate negative "unapplied" column, so the row total equals the party balance. Aging is "as of" a date using today's allocations (not a historical replay). Statement: opening = balance of everything dated before `from`, then documents and payments by date with a running balance. | DECIDED (Claude) |
| D-118 | Sale prices (D-23 wiring): a line's price is the customer-group price for the item if one exists, else the item's default price; with the default price the group's discount % is the default line discount (a group price already is the special price, so discount 0). Omitted price / discount are filled in by the server. Without `sales.override_price` a line must use exactly those values (403 otherwise); the sales form shows them read-only. Sale-line prices are money (2 dp, like `sale_line.unit_price`). Changing the customer of a draft prices its lines again. `GET /api/customers/:id/prices?itemIds=` gives the form the same values. | DECIDED (Claude) |
| D-119 | Phase 4 API shape: sales, sales returns and payments follow D-102 (every save replaces all lines; numbers at posting; ids in bodies checked against the tenant, 400). Discarding a sale draft needs `sales.cancel` (D-113); sales-return drafts are discarded with `returns.create`. A sales return is created from a posted sale; price, discount and tax rate are copied from the sale line; the store defaults to the sale's store. A part payment at posting of a credit sale needs `payments.record`; a cash sale is paid by definition. Payments: record / allocate / void need `payments.record`, reading needs `payments.view`. Receivables, payables and statements need `reports.view` (`/api/receivables`, `/api/payables`, `/api/{customers,vendors}/:id/statement`); open documents for the payment form need `payments.view` (`/api/{customers,vendors}/:id/open-items`). Settings → Sales (`block_over_credit_limit`) needs `settings.manage`, audited as `settings.sales_update`. COGS and margin are omitted without `reports.cost_margin` (D-100). | DECIDED (Claude) |
| D-120 | Phase 4 web: the sale form stays on screen while the credit-limit warning is open (the draft is already saved); "Post anyway" (warn) or "Override and post" (block, with `sales.override_credit_limit`) posts it with `confirmOverLimit`. Without the override in block mode the screen says to ask a manager. The payment form spreads the amount over the party's open documents **oldest due first** until the user types an amount on a line; the rest stays on account. Customer returns start from the sale ("Return goods"); the list has no New button. Statements: `/statement?kind=&id=`, period defaults to the current month. | DECIDED (Claude) |
| D-121 | Printable invoice (`/sales/:id/print`) and purchase order (`/purchase-orders/:id/print`): plain browser print pages (company name, document, lines, tax per rate, totals), marked **"Layout not verified"** until Q15 is answered. No TIN lines, legal wording, IRN or QR yet (e-invoice deferred, D-43). | DECIDED (Claude), legal content OPEN (Q15) |
| D-122 | Refresh rate limit raised from 60 to **300 per minute per IP**. Every full page load refreshes once, and a shop or office usually shares one public IP, so 60/min was reachable in normal use (the browser test suite hit it) and the user was signed out. Refresh tokens are 32 random bytes, so the limit only stops floods. The browser now treats a 429 on refresh as "wait": it waits for `Retry-After` (at most 10 s) and tries once more. | DECIDED (Claude) |

| D-123 | Withholding (Q12): **not a line tax**. A withholding receipt is a **payment with method `withholding`** (receipt number in `reference`, base and rate copied), allocated to exactly one posted sale (`in`: the customer withheld, we claim it) or purchase (`out`: we withheld, we owe it). Base = document total minus its tax (amount before VAT), ETB. Rate = a tenant `tax_rate` of kind `withholding` (e.g. 3 %, 30 % for no TIN), never hardcoded. Amount suggested as base × rate (half-up, 2 dp) but may be typed, because the receipt is the fact; never more than the document still owes. One live receipt per document; void (D-116) to record it again. Only while tax is on. Settings: `tenant.withholding_agent` (we withhold from vendors), `tenant.withholding_goods_threshold` (when screens suggest a receipt; NULL = never; services threshold comes with service bills); `customer.withholds_tax`. `withholdingSummary(period)`: claimable (in) and owed (out). Migration 0015. | DECIDED (Claude), legal facts from the owner |
## Process
| ID | Decision | Status |
|---|---|---|
| D-70 | Closed beta after Phase 4 with manual billing before public self-signup | PROPOSED |
| D-71 | Gaps list accepted and included: returns, payments object, movement ledger, adjustments, units of measure, tax lines, FX, audit log | DECIDED |

## Worked-example facts used across docs and mockups
- Sample tenant in mockups: "Selam Import & Wholesale PLC" (fictional).
- Kebede Hardware owes 312,000 ETB, 21 days overdue, credit limit 500,000.
- Batches: B-0098 (12 @ 1,420, Merkato), B-0104 (38 @ 1,505, Merkato), B-0104-1 (28 @ 1,520, Bole).
- PO-0042 Shenzhen Parts: OLED screen 200 ordered / 60 received; Charger 300 ordered / 100 received → 160 of 500 received. PO status path: Draft → Sent → Partly received → Received → Closed (+ cancelled).
- Aging total 1,284,500 ETB (overdue 412,000).
- VAT registration threshold ETB 2,000,000 — **SOURCED**. Everything on pricing/plans: **not decided**.
