# Phase 2 report — Catalog & parties

Date: 2026-11-23. Covers session 4 (API) and session 5 (web screens, browser tests).
Status: **closed locally on 2026-11-23.** All acceptance criteria pass in automated tests, including browser tests, on the local PostgreSQL 18. **The CI run on PostgreSQL 16 is still outstanding:** it runs when the owner approves the commit and push.

## Acceptance criteria (docs/07-roadmap.md)

| Criterion | Result | Evidence |
|---|---|---|
| Electronics → Mobile → Screen works end to end (attributes inherited, Model / Screen type captured) | ✅ | API: `apps/api/test/catalog.int.test.ts`. Browser: `e2e/catalog.e2e.ts` "category tree with inherited attributes shows Defined in" and the item test. |
| Moving an item between categories behaves per decision (D-86) | ✅ | API tests; browser test "item in Screen keeps hidden values when moved away and back". |
| Import handles errors per row | ✅ | API: `apps/api/test/import.int.test.ts`. Browser: `e2e/parties.e2e.ts`: a bad row is reported with its line number, nothing is saved; the fixed file imports all rows. |
| All endpoints covered by cross-tenant and role-matrix tests | ✅ | Generated suite in `apps/api/test/api.tenancy.test.ts`; browser test "another tenant cannot open this tenant's item". |

Local run 2026-11-23: `pnpm lint` ✅, `pnpm typecheck` ✅, `pnpm test` 507/507 ✅, `pnpm test:e2e` 9/9 ✅, `next build` ✅ (PG18).

## What was built
**API (session 4):** stores, units, category tree + attribute definitions with inheritance, items (attributes, unit conversions, reorder per store, group prices), vendors, customers, customer groups, tax rates + on/off switch, CSV import (all or nothing).

**Web (session 5)**, layout from `docs/mockups-source/Items.dc.html`:
- `/items`: category tree, item list (search, show inactive, paging), category panel (rename, move, deactivate, attributes with **Defined in**, add / edit / delete attribute).
- `/items/new`, `/items/<id>`: item form. The tax rate field shows only when tax is on. Reorder levels show only with `stores.view`, group prices only with `customers.view`. Read-only without `items.manage`.
- `/vendors`, `/customers` (+ groups with discount %), `/stores` (stores + units), Settings → **Tax** section, `/import`.
- Nav entries by permission (cosmetic; the API decides).

**Browser tests (session 5):** Playwright, `pnpm test:e2e`, 9 tests in `e2e/`. Also added to CI.

## Bugs found by the browser tests (fixed)
1. **Items page:** a slow reply for a category the user had already left replaced the selected category, so a new category could be created under the wrong parent. Now only the latest request updates the screen.
2. **Item form:** on moving an item back to its old category, the form sent empty values for attributes the API was hiding (D-86). That erased the kept values and the save failed with "Required". Now an update sends only the attributes the user changed.

## Decisions closed in this phase
D-87…D-91 were marked DECIDED by Claude on 2026-11-23 under the owner's delegation (see `CLAUDE.md` working agreements). Summary, so the owner can overrule any of them:
- **D-87:** no new permission keys. Units under `items.manage`, categories under `categories.manage`, tax under `settings.manage`, groups under `customers.manage`.
- **D-88:** attribute names are unique along a category path. The type is fixed after creation. An attribute can only be deleted while no item has a value for it.
- **D-89:** import is checked row by row and is all or nothing. It only creates, never updates, with at most 5,000 rows per file (**ESTIMATED**). Bulk update stays open as Q21.
- **D-90:** while tax is off, the API refuses tax data and the UI shows none. Rates are deactivated, never deleted.
- **D-91:** nothing in the catalog is hard-deleted. A store holding stock cannot be deactivated. A base unit cannot change once there are stock movements.

## Known limits (not blocking)
- Vendor, customer and store lists show at most 500 rows with no paging control (**ESTIMATED** enough for a small business).
- Stock on hand, batches and stock value on the item card are Phase 3.
