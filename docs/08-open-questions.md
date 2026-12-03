# 08 — Open questions and risks

Ask the owner (Alula) about OPEN items when a phase reaches them. Do not guess legal, tax or pricing facts.

## Open decisions
| # | Question | Needed by | Notes |
|---|---|---|---|
| Q1 | Hosting provider in Ethiopia (which data centre, specs, uptime, backup tooling, wildcard TLS support, outbound email/SMS reachability) | Phase 6 (dev earlier on Docker) | **Not researched.** Verify before committing |
| Q2 | Online payment gateway for subscriptions (which provider, settlement, fees, webhooks, refund, sandbox) | Phase 6 | **Not verified.** Manual activation fallback exists |
| Q3 | SMS provider and cost model (metered per tenant?) | R1.1 | Not researched |
| Q4 | Pricing plans and limits (users/stores/items per plan, trial length) | Phase 6 | Nothing decided; `plan` table empty |
| Q5 | Grace period length and data-retention/deletion policy for closed tenants | Phase 6 | Grace answered (owner 2026-12-02, D-153): 3 working days, then read-only. Retention/deletion of closed tenants still open |
| Q6 | ~~Who may post outside the backdating window~~ | Phase 3 | **CLOSED 2026-11-23:** nobody per posting; Admin widens the window in Settings (D-92). 7 days still ESTIMATED |
| Q7 | ~~Return matching rule for sales returns without a source sale line~~ | Phase 4 | **CLOSED 2026-11-24:** every return names a posted sale and its lines; last-consumed-first (D-113) |
| Q8 | ~~Transfer cost allocation basis~~ | Phase 3 | **CLOSED 2026-11-23:** by quantity (D-97) |
| Q9 | ~~Attribute values when an item changes category: keep hidden vs delete~~ | Phase 2 | **CLOSED 2026-11-23:** keep hidden (D-86) |
| Q10 | ~~Is "one admin" a hard limit or "at least one Admin"?~~ | Phase 1 | **CLOSED 2026-11-23:** at least one active Admin, more allowed (D-14) |
| Q11 | E-invoice: integration path, test environment, which tenants are in scope (turnover thresholds), IRN/QR format | R1.1 | Directive 1142/2026 referenced; details **not verified here** — fetch the primary source |
| Q12 | Withholding tax mechanics | Phase 4 | **RESOLVED (owner, 2026-11-24) → D-123.** The payer keeps 3 % of the amount before VAT (goods 20,000 birr and more, services 10,000 birr and more), reports it to the government and gives the payee a withholding receipt; the payee claims that amount back. Checked against EY tax alert on Proclamation 1395/2025 (Dec 2025): 3 % (was 2 %), goods over ETB 20,000, services over ETB 10,000, effective 7 Aug 2025; **30 %** when the supplier has no TIN and no business licence. **Still to confirm with an accountant:** "over" vs "and more" at exactly the threshold; threshold per invoice or per contract; whether buyers also withhold VAT. |
| Q13 | ~~Ethiopian calendar library choice and conversion edge cases (Pagume)~~ | Phase 3 | **CLOSED 2026-11-23:** own converter, no library (D-109); Pagume/leap edges and every day 1900–2100 tested. Display wiring still to build |
| Q14 | Data-protection / personal-data law and hosting rules | before launch | **Not researched.** Get local legal advice |
| Q15 | Print formats/legal invoice layout requirements | Later (owner, 2026-11-24: "invoice printing should wait") | The existing plain print pages stay, marked "Layout not verified"; no legal layout work until the owner asks |
| Q16 | ~~Walk-in customer and default "Main" store as seeded defaults~~ | Phase 1 | **CLOSED 2026-11-23:** yes, both seeded (D-80) |
| Q17 | ~~Default role presets (permission matrix)~~ | Phase 1 | **CLOSED 2026-11-23:** five presets, adjustable by Admin (D-13) |
| Q18 | ~~Negative stock toggle in Settings~~ | Phase 1 | **CLOSED 2026-11-23:** no toggle in R1; negative stock always blocked; app role cannot change the column (D-35, migration 0009) |
| Q19 | Trial length and trial limits (placeholders in Signup mockup) | Phase 6 | Not decided |
| Q21 | Should CSV import also **update** existing items (match by SKU), e.g. to change prices in bulk? Phase 2 builds create-only (D-89) | Phase 4 or later | Ask before building |
| Q20 | Email reminders: daily digest only (as drawn) or also immediate emails? | Phase 5 | **Closed (Claude, 2026-11-26): daily digest only, D-138.** |
| Q22 | Amharic UI (D-149, `docs/plans/amharic.md` §6): (1) who reviews the Amharic — **answered 2026-12-01: the owner (native speaker) reviews it and changes texts when he wants**; (2) timing — **answered: Amharic on now** (`AMHARIC_UI` default on); (3) accountant: must printed invoices be in Amharic or bilingual? (with Q15, OPEN, legal); (4) landing FAQ says "available in English and Amharic": only the landing site is, today | before paid launch | Ask the owner |
| Q23 | Phones (D-155, `docs/plans/phone.md`): which screens are arranged for phones? Proposed: dashboard, sales, payments, customers, stock lookup, receivables, reminders; the rest work on a phone but are arranged for a computer. Do shop staff receive goods (purchases) or do transfers on a phone? | — | **Closed (owner, 2026-12-04): all screens, no split** ("make all suitable for phone too without splitting"). |

## Known risks (blunt)
1. **Launch-risk stack for one builder.** Self-signup + online payment on day 1 + local data-centre hosting + FIFO costing + RLS multi-tenancy, each hard alone. Recommended mitigation: closed beta after Phase 4 with manual billing; keep manual activation permanently as fallback.
2. **Stock engine correctness.** FIFO with landed cost, transfers, returns and concurrency is where bugs become money. Mitigation: test-first, property tests, reconciliation view, nightly checks.
3. **Cross-tenant leak.** One incident ends trust. Mitigation: four-wall design, mandatory automated tests, external penetration test, no shortcuts to the app role.
4. **Hosting reliability and backups in-country** are unverified. Mitigation: monthly restore drills, off-site copies, documented recovery time; do not promise uptime numbers you have not measured.
5. **Regulatory drift** (tax, e-invoice, data protection). Mitigation: tax settings are data not code; e-invoice hooks exist; verify primary sources before each build step.
6. **Scope creep.** The accepted gap list (returns, payments, ledger, adjustments, UoM, tax lines, FX, audit) already widened R1. Resist adding POS, accounting, or integrations before the beta.
7. **Single-builder bus factor.** Keep docs current, keep decisions in `02-decisions.md`, keep tests as the spec.
8. **Seasonality analytics** need ≈12 months of data; do not sell it at launch.

## Estimated vs sourced
- **SOURCED:** VAT registration threshold ETB 2,000,000; e-invoice directive reference (title/number only; content not independently verified in this package).
- **ESTIMATED:** backdating window 7 days; grace period 7 days; Argon2 tuning target; seasonality needs ≈12 months.
- **NOT RESEARCHED:** hosting providers, payment gateway, SMS provider, data-protection law, withholding mechanics, local invoice print rules.
