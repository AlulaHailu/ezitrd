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
| D-13 | Roles: Admin, Manager, Storekeeper, Sales, Viewer; adjustable permissions; Admin has all; optional store restriction | DECIDED (presets PROPOSED) |
| D-14 | Each tenant has one or more Admin users plus multiple other users | DECIDED |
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
| D-33 | Transfer creates child batch: cost = source cost + transfer cost/qty; keeps original received_date | PROPOSED |
| D-34 | Customer return creates new batch at original batch cost; keeps original received_date | PROPOSED |
| D-35 | Negative stock blocked in R1 (tenant flag column reserved, not implemented). **Conflicts with the Settings mockup toggle — see Q18** | PROPOSED |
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
| D-61 | Monorepo layout (web, api, stock-engine, db, shared); Fastify; Kysely-style query layer; Vitest + Testcontainers; Argon2id; decimal.js | PROPOSED |
| D-62 | Local Ethiopian data-centre hosting; backups 3-2-1, off-site, PITR, monthly restore drills | DECIDED (provider NOT researched) |
| D-63 | Integrated online payment for subscriptions from day 1, manual activation as fallback | DECIDED (gateway NOT verified) |
| D-64 | SMS through a local provider, metered | PROPOSED (provider NOT researched) |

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
