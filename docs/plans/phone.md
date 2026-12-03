# Phones and tablets (D-155)

Owner, 2026-12-03: "I saw the system in a phone and it doesn't look good at all." Owner, 2026-12-04: include
"Add to home screen".

## What a phone shows today (checked 2026-12-04, production build of 5e85a5e, 390 px wide, `sample` business)

- **Menu:** stacked on top of every page; the page heading starts about 1,200 px down (all sections open).
- **Header:** the page name is cut ("Overview / Dashboa"); "Sign out" breaks onto two lines beside the bell and EN/አማ.
- **Lists wider than the screen** (table width / space): Sales 707/316, Receivables 764/316, Stock 446/316,
  Items 382/316. Right-hand columns (totals, older age buckets) are off-screen; numbers and dates wrap 2-3 lines.
- **New sale / new purchase:** the line table is cut after Quantity (price and amount off-screen).
- **Dashboard (D-154):** fits in one column; only one small table is too wide (379/314).
- **Sign-in pages:** fine.
- Input text is 14 px: iPhones zoom in on every field tap.

## The rule

One system, one set of screens, one address. Each screen rearranges itself by **screen width** (CSS), not by device
type: a narrow browser window on a computer gets the phone layout; a tablet upright looks like a phone, sideways like
a computer. Nothing is hidden on a phone, only arranged differently. No separate phone site, no app-store app.

Widths (ESTIMATED, settled while building): phone below 720 px, tablet 720-1000 px, computer above. The computer
layout stays as it is.

## Steps

0. Re-check the `pnpm dev` reload loop (seen on a9794d3: every open page reloaded about 6 times a second in any
   browser; development only). Fix first if it is still there.
1. **Menu behind ☰ on phones.** The D-154 menu, unchanged (icons, folding sections, user card), slides in from the
   side; closes on a menu click, outside tap or Escape; focus kept inside while open. Phone header: ☰, page name,
   bell. EN/አማ and Sign out move into the slide-in menu next to the user card.
2. **Lists as cards on phones.** One shared way for all tables: each row becomes a card with the main facts (number,
   status, date, party, amount) and the rest under them with their column names. Done once in the shared table
   pieces, then checked screen by screen.
3. **Entry forms on phones** (every form: sale, purchase with additional costs, purchase order, payment, returns, transfer, adjustment, item, settings, import): each line stacks: item across the
   full width, then quantity, price and amount in one row; "Available: n" kept.
4. **Touch details:** buttons and fields at least 44 px tall; input text 16 px (no iPhone zoom); number keypad for
   quantities and prices (`inputMode="decimal"`); dialogs fit the screen.
5. **Dashboard:** fix the one too-wide table.
6. **Browser tests at phone size** (390 px): no page scrolls sideways (except a table deliberately kept as a table),
   the menu opens and navigates, a sale and a purchase can be posted on a phone, every screen of the menu opens without sideways scrolling; screenshots of every screen at phone, tablet and
   computer size for the owner.
7. **Add to home screen** (owner, 2026-12-04: include). Web app manifest (name EziTrd, start `/dashboard`,
   standalone, brand colour), EziTrd icons in the sizes phones need (from `logo/`), iPhone meta tags; check the CSP
   still allows it. User guide: how to add the icon on Android and iPhone. The icon is EziTrd's, not a business's
   logo (one address for all businesses, D-152); it needs the internet (no offline copy); the 15-minute idle
   sign-out (D-83) still applies.

ESTIMATED: about 3 sessions (every screen, not only the daily ones).

## Which screens (Q23, answered)

Owner, 2026-12-04: "make all suitable for phone too without splitting". **Every screen is arranged for phones**:
the business app (all menu entries, document views, print pages stay print layouts), the sign-in pages, the support
view and the platform console (`/admin`). No sideways scrolling anywhere except inside a deliberately wide element
(e.g. a chart shown as a table), and then only inside its own box.

## Progress

- **Step 0 done (2026-12-04, session 45).** The `pnpm dev` reload loop came from a stale Turbopack dev cache, not our code: the
  server answered every new page connection with a "restart" of Next's own entry chunk, then "HMR hash mismatch".
  Fix: stop the dev server, delete `apps/web/.next/dev`, start again (loop gone: no rebuild messages, 1 page load).
- **Step 1 done (2026-12-04).** `apps/web/src/app/(app)/layout.tsx`: ☰ button (phone only), the menu as a slide-in
  panel (`#side-menu`, backdrop, close button, Escape, page change, wide screen closes it; `inert` on the page
  behind; focus into the menu on opening, back to ☰ on closing), EN/AM + Sign out inside the panel on phones
  (`.side-phone`), in the header on computers (`.desk-only`); header on phones = ☰, page name, bell (44 px).
  CSS in `globals.css` (phone rule below 720 px, reduced-motion respected). Icons `menu`, `close`; texts
  `layout.openMenu` / `layout.closeMenu` (Amharic in the glossary as **check**). The browser-test sign-in helper
  accepts ☰ as "signed in". `e2e/phone.e2e.ts` (4 tests, screenshots `test-results/phone/`). Computer layout
  unchanged (screenshot compared). Lint, typecheck, shared tests, browser tests phone + language + catalog +
  insight + auth (19) pass locally (PG18); the full browser suite was not run.
- **Step 2 done (2026-12-04).** One shared way, not table by table: `apps/web/src/lib/table-cards.ts`
  (`cellLabels()` unit-tested; `watchTables()` gives every body cell of a `.tbl` / `.adm-table` a `data-label` with
  its column heading and marks the table `data-cards`, again after every page change, e.g. new rows or a language
  switch), mounted once in the root layout (`components/TableCards.tsx`), so the business app, support view and
  console all get it. CSS in `globals.css`, `@media screen and (max-width: 720px)`: each row a card, first cell =
  title (number, name or item), other cells "column name … value"; a cell across the whole row ("Nothing here yet")
  has no label; cells with a field get labels of one width (entry tables are usable now; step 3 still stacks them as
  planned). Left as tables: tables without a header row (short label/value tables, they fit) and `data-keep-table`
  (only the dashboard's "Show as table" chart table, scrolls in its own box). Printing keeps tables (`screen` only).
  Measured after, 390 px, `sample` business, dev server: every menu page and every document view (sale, purchase,
  order, transfer, adjustment, payment, both returns, statement, new sale, new purchase) is 390/390 wide, all list
  tables 316/316. Dashboard's too-wide table (step 5) is fixed by this too. `e2e/phone.e2e.ts` +3 tests (no menu
  page scrolls sideways and every list table is cards; a cell shows its column name; print and computer keep the
  table). Not checked at phone size yet: the platform console's own shell (its sidebar), left for step 6.
- **Next: step 3** (entry forms: item across the full width, then quantity, price and amount in one row).
