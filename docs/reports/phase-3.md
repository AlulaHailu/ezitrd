# Phase 3 report — Buying & the stock engine

Sessions 6–9, 2026-11-23. Commits 89eaf9f (engine), 1333b6a (API), 75431e8 (web); session 9 (cancelling posted documents, Ethiopian calendar converter) is **not committed yet**.
Tests run on the local PostgreSQL 18; CI runs everything on PostgreSQL 16 (green for 75431e8).

## Acceptance criteria (docs/07-roadmap.md)
| Criterion | Status | Where |
|---|---|---|
| T1–T6, T9–T14 pass | pass (T7 too; T8 is the sales return, Phase 4) | `packages/stock-engine/test/engine.int.test.ts` |
| Property tests pass | pass: 3 seeds × 120 random operations, now including random **cancels** of posted purchases, adjustments and returns | `packages/stock-engine/test/property.int.test.ts` |
| `v_stock_balance_mismatch` empty after randomized runs | pass (checked every 10 steps and at the end) | same |
| Concurrent-sale test on real Postgres | pass (forced overlap + free race, T6) | `engine.int.test.ts` |

Full suite: 891 tests (unit, integration, tenancy) + 18 browser tests pass locally. Lint and typecheck pass.

## What was built
- `packages/stock-engine`: FIFO posting of purchases (FX, additional costs by value / qty / manual split, PO progress, payment at purchase), sales (stock part), transfers (dispatch / receive / cancel), adjustments incl. opening stock, purchase returns, **cancelling posted purchases / adjustments / returns** (session 9), retry on deadlock / serialization failure. Only `ledger.ts` writes `batch`, `stock_movement`, `stock_balance`.
- API: purchase orders, purchases, transfers, adjustments, purchase returns, stock views (on hand, batches, movement ledger, valuation + in transit), Settings → Stock, `Idempotency-Key` on every signed-in POST, and `POST …/:id/cancel` for posted purchases, adjustments and returns (reason required).
- Web: screens for all of the above, plus a "Cancel …" button with a reason box on posted purchases, adjustments and returns, and a note showing who cancelled, when and why.
- Migrations 0011, 0012, 0013.
- `packages/shared/src/ethiopic.ts`: Ethiopian ⇄ Gregorian converter (Q13, D-109). Not used on screens yet.

## How a cancel works (D-106…D-108)
Nothing is edited or deleted. Every stock movement of the document gets a reversing movement (same type, opposite sign, dated today), the document keeps its number and becomes "Cancelled". It is refused, with nothing written, when:
- goods it brought in were already sold, moved or returned ("record a return or an adjustment instead");
- a purchase has a payment recorded ("void the payment first": payment void arrives with Phase 4).

## Decisions made in this phase (Claude, owner may overrule)
D-92…D-105 (sessions 6–8, listed in `docs/02-decisions.md`), and in session 9:
- **D-106** cancel = reversing movements dated today, number kept, reason required.
- **D-107** refuse when the stock is no longer there or a payment exists; PO quantities and status roll back.
- **D-108** cancelled return keeps its credit as history; Phase 4 payables count posted documents only.
- **D-109** Ethiopian calendar: own tested converter instead of an npm library.

## Not built (on purpose)
- **Ethiopian date display and entry** (Settings → Preferences toggle exists in the mockup, `tenant.calendar_pref` exists in the DB). Converter is ready; first task of the next session.
- Purging old `idempotency_key` rows: needs the background-job runner (Phase 5).
- Purchase tax lines (D-96, Phase 4).
- Search-as-you-type item picker (D-105, only if a tenant has more than ~5,000 items).
- Cancelling a purchase that has a payment: needs payment void (Phase 4).

## Known, not fixed (low risk)
- Two tabs refreshing the session at the very same moment can trip refresh-reuse detection and sign both out.
- Cosmetic: rates and unit prices show all stored decimals (100.000000, 8.5000).
- Phase 1 browser tests still missing for: forgot / reset password, Sales user limits, idle-timeout warning.
