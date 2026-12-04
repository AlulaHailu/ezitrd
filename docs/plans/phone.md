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
- **Step 3 done (2026-12-04).** CSS only, once for every form (`globals.css`, block "D-155 step 3"), on top of
  step 2's cards: a card row that holds fields becomes a grid. The item (first cell) across the card; number fields
  (`inputmode`, `type=number`, or `data-number`) in narrow columns side by side, their names above them, "Available:
  n" under the quantity, fields keep one height; the line's own figures (total, value, on hand) as "name … value";
  pickers and text fields (tax, batch, description) across the card; Remove on the right; empty cells take no room.
  Sale line at 390 px: item / quantity · price · discount / total. The adjustment's signed quantity (`-5`) has no
  number keypad on purpose (iPhone number keypads have no minus key) and carries `data-number` for the layout.
  Form fields outside tables (`Field` in a `.row`): one per line, full width (some had a narrow fixed width).
  Radio/checkbox labels keep their text beside the box (Settings -> Sales). The Gregorian date under an Ethiopian
  date (`.date-eq`) takes its own line on phones instead of lying over the next field's name. Found and fixed on
  the way: Settings -> Support access "What is the problem" field had no field style; the import help text showed
  `Electronics &gt; Mobile &gt; Screen` (escaped during the D-151 text move). Checked at 390 px on the `sample`
  business (dev server): new sale, purchase (with additional costs), order, transfer, adjustment, both returns,
  payment, item, customers, vendors, stores, users, settings, import: all 390/390 wide. `e2e/phone.e2e.ts` +4 tests
  (setup through the forms at phone size incl. import with the in-app confirm box and opening stock; sale line
  layout measured; purchase line; computer keeps the table row). The additional-cost rows and the item page's
  units / reorder / group-price rows are field rows, not tables: they now stack one field per line.
- **Step 4 done (2026-12-04).** Number keypad (`inputMode`) added where it was missing: TIN (customers, vendors),
  withholding amount, console VAT rate / threshold / grace days, console dialog number fields. Then CSS only
  (`globals.css`, block "D-155 step 4", phone width only, after every other rule): every button (`.btn`,
  `.btn.small`, link-style buttons, console buttons, any `<button>`), field (`.in`, plain inputs and selects), the
  settings section links and the "← back" links at least 44 px tall; check boxes and radio buttons 22 px with their
  line 44 px; the brand-colour swatch 44 px. Text in every field (business app, sign-in pages, console) 16 px, so an
  iPhone no longer zooms in on a tap; number fields in a document line get less inner space so 16 px figures still
  fit side by side. Dialogs: the confirmation box and the console's dialogs are never taller than the screen
  (scroll inside), buttons share the width; the form-check message stays inside the screen. The landing page's hero
  email field was 15.4 px: now 16 px (`public/site/assets/v3.css`). Found and fixed on the way: "Import 1 rows",
  "Import 1 items?", "1 items imported." (English plurals for one row; Amharic needs no change). `e2e/phone.e2e.ts`
  +3 tests: every button / field / section link on all 21 menu pages and 5 new-document forms measured (≥ 44 px,
  text ≥ 16 px); the sign-in pages and the console sign-in measured; a confirmation box at phone size fits the
  screen with 44 px buttons sharing the width (screenshots `test-results/phone/`). 14/14 phone tests and the
  parties / stock / withholding browser tests pass locally (PG18); computer layout unchanged (only phone-width
  rules). Not measured yet: the console's own pages (step 6).
- **Step 5 done (2026-12-04, session 47).** Checked, nothing to change: the dashboard's "Show as table" stays a table
  (`data-keep-table`), its box stays inside the screen and scrolls on its own; the page is 390/390 wide. Tested
  (after a sale, so the chart exists).
- **Step 6 done (2026-12-04, session 47).** `e2e/phone.e2e.ts` +6 tests, `e2e/admin.e2e.ts` +1, shared sizes and
  checks in `e2e/support/phone.ts` (`PHONE` 390, `TABLET` 768×1024, `TABLET_WIDE` 1024×768, `COMPUTER` 1366;
  `pageWidth`, `tooSmall`). On a phone: a vendor and a customer added, a purchase posted (stock in), a cash sale
  posted, stock page shows what is left; every form and posted document fits. Tablet upright and on its side: every
  menu page, the 7 new-document forms and the posted sale + purchase have no sideways scrolling and finger-sized taps.
  Console at phone and both tablet sizes: all 10 pages (incl. a business page) fit and are finger-sized; the menu
  sits above the page. Screenshots for the owner: `test-results/phone/screens/{phone,tablet,computer}/` (30 screens
  each) and `screens/console-{phone,tablet,computer}/` (10 each).
  Found and fixed by these tests:
  - a tablet (touch screen, computer layout) had 32–36 px buttons: the step 4 sizes now also apply on any touch
    screen (`pointer: coarse`), not only below 720 px; computers with a mouse unchanged.
  - the console had no phone layout at all (220 px sidebar beside a squeezed page). Below 900 px the sidebar is a
    bar at the top: brand, email · role, Sign out; then the menu as one row that scrolls sideways, the current
    page's entry scrolled into view (`(console)/layout.tsx`, `admin.css`). On a tablet on its side the sidebar stays.
  - the console's Businesses list made an upright tablet scroll sideways (the grid column grew with the table):
    column capped, top bar below 900 px.
  - the Audit log's "Change" JSON had no break points and widened the page: it now breaks where needed.
  - the console's email under the menu broke mid-word everywhere (`break-all`): now only where it must.
  - business summary on a phone: narrower label column, long emails break instead of touching the card edge.
  - seen on the tablet screenshots (the tests passed): on an upright tablet the business app's 248 px menu left
    document lines so little room that the sale's Price field was ~28 px wide. The menu is now behind ☰ below
    **900 px** (was 720; `globals.css` + `PHONE_WIDTH` in `(app)/layout.tsx`); lists and forms keep their computer
    layout there (cards still only below 720 px). New check in the tablet test: every number field in a document line
    is at least 64 px wide (`narrowNumbers`). On its side (1024 px) the menu stays and the fields are wide enough.
- **Step 7 done (2026-12-04, session 48).** `apps/web/src/app/manifest.ts` (served at `/manifest.webmanifest`, linked
  from every page of the root layout, the console included): name/short name EziTrd, start `/dashboard` (signed
  out it leads to `/login?next=%2Fdashboard`), scope `/`, standalone, white background, theme colour EziTrd green
  `#0f5b43` (Android status bar while the app is open; the browser tab colour is unchanged, no `theme-color` meta).
  Icons in `apps/web/public/icons/` (192, 512, 512 maskable with the mark inside the 80 % safe circle, 180
  apple-touch-icon on white because iOS fills see-through parts black; tab icon `favicon.svg` + `favicon-48.png` = the mark on a **white circle** with see-through corners, owner 2026-12-04: the see-through landing icon nearly vanished on dark and coloured tab bars), all made by
  `node scripts/make-app-icons.mjs [--source mark.svg]` from the mark the landing and sign-in pages already show
  (`public/site/assets/logo.svg`, the green "E"; that file is marked as a placeholder for the official logo: when an
  official SVG mark arrives, run the script with `--source` and the names stay). iPhone tags through the root
  layout's metadata (`apple-touch-icon`, `apple-mobile-web-app-title` EziTrd, `mobile-web-app-capable`, status bar
  default). No service worker (no offline copy, as planned); Chromium now counts that as installable. CSP unchanged:
  `default-src 'self'` covers the manifest, `img-src 'self'` the icons. The landing and confirm pages (static HTML) now use the same
  tab and iPhone icons (the old `public/site/assets/favicon.png` / `apple-touch-icon.png` removed) and have no manifest link. `e2e/home-screen.e2e.ts` (5, production build so the CSP is
  on): manifest fields, every icon served at its stated size, the head tags on the sign-in page and the console,
  Chromium's own reading (`Page.getAppManifest`: no errors; `Page.getInstallabilityErrors`: none), no CSP or
  manifest console message, the landing page's icons, and the tab icon's pixels (clear corner, white rim, green mark). User guide §1: how to add the icon on Android and iPhone.
  Not checked (needs a real phone): the icon on an actual home screen and the standalone window. On iPhone a home-screen
  app keeps its own cookies, so the user signs in once more inside it; our refresh cookie is a browser-session cookie
  (D-83), so after the app is closed the user may need to sign in again (the strict idle rule anyway).
- **After step 7: wider text (2026-12-04, session 48).** CI (Linux, PG16) failed two layout tests that pass on
  Windows: Linux draws text in DejaVu Sans, wider than Segoe UI. (1) Phone purchase line: "Unit price (ETB)" wrapped
  onto two lines and its field sat 15 px below the quantity field. Now each number cell of a document line takes
  three rows of the line's grid (name, field, note) shared with its neighbours (CSS `subgrid`), the name sitting just
  above its field: fields stay in one line whatever the names do. (2) Console Income page at tablet width (768):
  the payments table was 21 px wider than the screen (an email with no break point). Console table cells now break
  long words where they must (`overflow-wrap: anywhere`); figures stay on one line. Same problem on a phone whose text
  size is turned up, so the layout was fixed, not the test. The layout checks (phone menu pages, sale and purchase
  lines, tablet screens, console at phone/tablet size) now redraw each page in a wide font first (`wideText()` in
  `e2e/support/phone.ts`: Verdana on Windows, DejaVu Sans on Linux), so they fail here too, not only on CI.
