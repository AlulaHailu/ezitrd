# EziTrd — Claude Code hand-off package

Design package for **EziTrd**, a multi-tenant trade and inventory system for small and mid-size traders. Phase 0 (design) is finished. This package is the input for Phase 1 onward in Claude Code.

## How to use it
1. Create an empty repo, e.g. `ezitrd/`, and copy the contents of this folder into its root.
2. Open Claude Code in that folder. It reads `CLAUDE.md` automatically.
3. Paste the prompts from `docs/KICKOFF_PROMPTS.md` one phase at a time. Start with **Phase 1 — Foundation**.
4. Do not skip ahead. Phase 1 (tenancy + RLS + tests) protects everything built after it.

## What is in here
| Path | Purpose |
|---|---|
| `CLAUDE.md` | Rules and conventions Claude Code loads every session |
| `docs/01-product-brief.md` | What the product does, per module |
| `docs/02-decisions.md` | Decision log: DECIDED / PROPOSED / OPEN |
| `docs/03-data-model.md` | Entities, relationships, invariants, ER diagram |
| `docs/04-stock-engine.md` | FIFO/costing algorithms and worked examples (= first tests) |
| `docs/05-security-multitenancy.md` | Isolation design, roles, permission keys, test plan |
| `docs/06-screens.md` | Screen inventory mapped to the mockups |
| `docs/07-roadmap.md` | Phases 1–6 with acceptance criteria |
| `docs/08-open-questions.md` | Unresolved items and known risks |
| `docs/KICKOFF_PROMPTS.md` | Copy-paste prompts per phase |
| `db/migrations/0000–0008` | PostgreSQL schema with row-level security |
| `db/seed/reserved_subdomains.sql` | Subdomains tenants may not claim |
| `db/tests/rls_smoke.sql` | Database-level isolation smoke test |
| `docs/reference/` | Full narrative spec (DOCX, 22 pages) |
| `docs/mockups-source/` | 10 screen mockups (design-canvas source files) |

## Honest status
- The markdown is the working copy of the design. The DOCX is the polished narrative and may fall behind.
- The SQL was syntax-checked and run against PostgreSQL 16 when this package was built (see the note at the end of `db/migrations/README.md`), but there is no application code, no tests, and nothing has been load-tested. Expect fixes in Phase 1.
- Items marked **ESTIMATED** or **OPEN** are not confirmed. Hosting providers, the online payment gateway, SMS provider and e-invoice integration were not researched or verified.
- The launch plan stacks several risks for one builder: self-signup, online payment on day 1, local data-centre hosting, FIFO costing, and RLS. The roadmap recommends a closed beta with manual billing after Phase 4. See `docs/08-open-questions.md`.
