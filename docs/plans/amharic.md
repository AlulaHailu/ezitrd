# Plan: EziTrd in Amharic (D-149)

Owner asked on 2026-12-01: "plan for the system to work in Amharic too". This changes the "English UI" part of D-04
(the calendar part stays). Status: **steps 1–2 built (sessions 29–30, 2026-12-01); steps 3–6 not started.** Estimates are
**ESTIMATED**.

## 1. Where we are today

| Part | Today |
|---|---|
| Landing site, `/am`, workspace page | **Already in English and Amharic** (`apps/web/public/site/assets/i18n-am.js`, 229 lines, language switch). Needs a native review before launch (already on the launch list). |
| Signup | Stores `pending_signup.language` (`en`/`am`), but **every signup email is English**. Someone who signs up in Amharic then lands in an English app. |
| App screens (`apps/web/src`, 62 `.tsx` files, ≈12,300 lines) | All text is written straight into the code in English. No translation layer. `<html lang="en">`. ESTIMATED 1,500–2,500 pieces of text. |
| Server messages | ≈170 places give English messages (`badRequest('…')`, `conflict('…')`, `validation('…')`); the web shows `error.message` as it comes. Every error also has a stable `code`. |
| Emails | Invite, password reset, daily digest, signup confirmation, find-workspace, ops alerts: English only. |
| Dates | Ethiopian calendar already works (D-110), but the month names are English ("Meskerem 1, 2017"). |
| Fonts | The app uses Inter only. Amharic text people type (item names, customer names) falls back to whatever font the device has. The Ethiopic font is already self-hosted for the landing site. |
| Data people type | Item, customer and vendor names can already be in Amharic. Search works (`lower()` does nothing to Ethiopic letters, matching still works). Sorting by Unicode order already follows the traditional fidel order (ሀ ለ ሐ መ …). |
| Export / import | CSV is UTF-8 with BOM, so Excel shows Amharic correctly (D-142). Column names are English. |
| Printed sale / PO pages | English; layout still waits on an accountant (Q15). |

## 2. What "works in Amharic" means (scope)

**In:**
1. Every screen of the app, including sign-in, invite, reset and error pages.
2. Every message the server sends that a person reads (errors, validation).
3. Every email to a customer's users (invite, reset, digest, signup, find-workspace).
4. Dates: Ethiopian and Gregorian month and day names in Amharic.
5. Money and numbers formatted for Amharic (see rule 6 below).
6. The user guide (`docs/user-guide.md`) in Amharic.
7. Printed sale and purchase-order pages in Amharic, or in both languages (after Q15).

**Out (unchanged):**
- What people type is never translated. An item called "Samsung A15" stays that way in both languages.
- CSV column names for export and import stay English. They work like field names; changing them would break files people already have. The Amharic user guide explains each column.
- Ops emails to the owner (`ops:check`, billing alerts) stay English.
- Item names in two languages (one name in English and one in Amharic per item) are not in this plan. If customers ask for it, it is its own small decision later.

## 3. Rules (DECIDED by Claude unless marked; the owner can overrule)

1. **Language belongs to each user**, not to the company: a shop owner may read English while the storekeeper reads Amharic. New column `app_user.language` (`en`/`am`). The company also has a default, `tenant.default_language`: new users start with it, and it is filled from the signup language. The calendar stays one setting for the whole company (D-110), so printed dates agree.
2. **Switching language:** a switch in the user menu (saved at once, audited) and EN / አማ on the sign-in pages, like the landing site. Before sign-in the choice is kept in a cookie (`ezitrd_lang`), otherwise taken from the browser's `Accept-Language`, otherwise English. The sign-in reply and `/api/me` carry `language`, so the first screen already shows in the right language (same approach as `calendar`).
3. **No translation library.** We write our own small helper, about 100 lines, that the owner can read later:
   - `packages/shared/src/i18n/en.ts`: every text has a key, for example `'sales.post.button': 'Post sale'`. English is the master list.
   - `packages/shared/src/i18n/am.ts`: the same keys. TypeScript **fails the build** if a key is missing or extra, so no screen can be half translated by accident.
   - `t('sales.post.button')`, with values filled in by name: `t('stock.available', { n: '12' })`. Where English needs a plural ("1 item" / "3 items"), the entry is a small function instead of a plain text. Amharic mostly does not need that.
   - Both dictionaries are shared by the web and the API, so the server can write emails and errors in the user's language. ESTIMATED size: ≈150–250 KB of plain text for Amharic, ≈40 KB after compression. Only the user's language is sent to the browser.
4. **Server errors:** every error keeps its `code`, which tests and the web already rely on, and gets a message key plus values. The server writes the message in the language of the person asking (user setting, otherwise the cookie / `Accept-Language`). The ≈170 calls change from `badRequest('SKU already used')` to `badRequest('err.sku_taken', { sku })`. Validation messages from zod get one translated message per check type.
5. **Emails** go out in the recipient's language: invites in the language chosen for the new user (company default), signup emails in `pending_signup.language`, the digest in each user's language. The subject and the body both come from the dictionary.
6. **Numbers:** ordinary digits (0–9), not Ge'ez numerals (፩ ፪ ፫); everyday Ethiopian business documents use ordinary digits. Same thousands separator (1,284,500.00). Money is shown as "ብር" in Amharic and "ETB" in English. Inputs accept the same digits in both languages. Stored values do not change (strings, `decimal.js`).
7. **Dates in Amharic:** Ethiopian months as መስከረም … ጳጉሜ, Gregorian months and weekdays from the browser's built-in `am-ET` names. These are added to `packages/shared/src/ethiopic.ts` and `apps/web/src/lib/dates.tsx`. Dates stored in the database do not change.
8. **Font:** add Noto Sans Ethiopic (already self-hosted, OFL licence) to the app's font list. Thanks to `unicode-range`, the 198 KB file loads only when Amharic letters are on the screen. This also fixes Amharic item names in the English app today. Ethiopic letters are taller and denser, so in Amharic we check the text size (14 px may need 15 px) and the line height in the browser and only then decide.
9. **Wording:** one **glossary** of the ≈100 core business words (purchase ግዢ, sale ሽያጭ, store, batch, receivable, payable, credit note, withholding, posted, draft, …) is approved **before** the bulk translation, so a word means the same thing on every screen. Start from the words the landing site already uses. Plain everyday Amharic of the Addis trade, polite form (እርስዎ), no made-up technical words. Where traders use the English word, we keep it.
10. **Nothing English left over:** an ESLint rule rejects plain English text in `.tsx` (there is a small list of allowed exceptions such as "EziTrd", "ETB", document numbers). It works like `no-alert` (D-144).
11. **Who may switch on Amharic for customers (OWNER).** **Answered 2026-12-01: the owner is the native reviewer; Amharic is on (`AMHARIC_UI` default on) and he changes texts as he sees them.** Original rule: Claude writes the first Amharic draft. A native speaker who knows trade or accounting must review it before customers see it (see Q22). Until then the Amharic choice stays hidden behind a setting (`AMHARIC_UI=on`), and the beta stays in English.

## 4. Steps

Test first where there is logic, as in earlier phases. **Steps 1–3 change nothing visible in English**; the 54 browser tests and ≈1,440 other tests show that nothing broke.

| Step | What | Tests | ESTIMATED |
|---|---|---|---|
| 0 | Glossary (≈100 words, draft by Claude) → owner/reviewer approves. Decide timing (Q22). | — | ½ session + reviewer time |
| 1 ✅ | **Plumbing (built session 29).** Migration: `app_user.language`, `tenant.default_language` (filled from signup). `t()` helper + dictionary types, language in sign-in / refresh / `/api/me`, `PATCH /api/me/language`, user-menu switch and EN / አማ on sign-in pages (hidden while `AMHARIC_UI` is off), `<html lang>`, font, Amharic dates and money in `lib/dates.tsx` / `lib/ui.tsx`. | Unit: `t()` filling values and plurals, a missing key fails the build, Amharic month names, Pagume. API: language saved and audited, user A cannot change user B, cookie / `Accept-Language` fallback. Tenancy suite covers the new route. | 1 session |
| 2 ✅ | **Move all screen text into `en.ts`**, file by file (mechanical, about 62 files), then switch on the ESLint rule. | Existing browser tests unchanged = English unchanged. | 1½–2 sessions |
| 3 | **Server text:** error helpers take keys (≈170 places), zod messages, the 5 user email templates (subject + body), export README in both languages. | API tests: same `code` and English text as today; the same error in `am` gives Amharic text; signup in Amharic → Amharic email (Mailpit / test mailer). | 1 session |
| 4 ✅ | **Amharic dictionary** `am.ts`: Claude's draft, following the glossary → native review → fixes. | Build fails on a missing key; script lists texts that are the same as English, for checking. | ½–1 session + reviewer time |
| 5 | **Amharic browser check:** every screen in Amharic at desktop and phone width, screenshots; fix wrapping, cut-off buttons, table widths. New `e2e/amharic.e2e.ts`: sign in, switch, main flow (purchase → sale → payment → dashboard) in Amharic, no English left in menus/headings, emails arrive in Amharic. Then turn `AMHARIC_UI` on. | Browser tests. | 1 session |
| 6 | **Printed pages and user guide:** sale / PO print in Amharic or both languages (waits on Q15 and the accountant: legal wording on an invoice is not ours to invent), `docs/user-guide.am.md`. | Browser screenshot of the print pages. | ½–1 session + review |

Total ESTIMATED: **5–7 Claude sessions**, plus the reviewer's time (the glossary is ~1 hour; the full review of ≈2,000 texts is ESTIMATED 1–2 working days for one person).

### Step 1 as built (session 29)
- Migration 0021: `app_user.language`, `tenant.default_language`. Signup (trial confirm and `billing:activate`) passes the signup language to the new workspace and its first Admin; `POST /api/users` gives new users the company default.
- `AMHARIC_UI=on|off` (default off). `packages/api/src/services/language.ts`: `offeredLanguages()`, `screenLanguage()` (a stored `am` shows English while off; the choice is kept).
- `language` + `languages` in the sign-in / refresh payload and `/api/me`; `languages` in `/api/public/branding` (sign-in pages). `PATCH /api/me/language` (`signed-in`, own row only, strict body, audited `user.language_update`, 400 `LANGUAGE_NOT_AVAILABLE` for Amharic while off).
- `packages/shared/src/i18n/{index,en,am}.ts`: `t()`, `fillParams()`, `languageFrom()` (cookie, then Accept-Language: for step 3), `Dictionary` type. Only 5 keys so far. `ETHIOPIAN_MONTHS_AM`, `formatEthiopian(iso, lang)`.
- Web: `apps/web/src/lib/i18n.tsx` (`LanguageProvider`, `useLanguage`, `useT`, `LanguageSwitch`), switch in the header and on the sign-in pages, cookie `ezitrd_lang`, a pick made just before sign-in is saved to the account, `<html lang>` follows, Noto Sans Ethiopic in `globals.css`, `DateText` / Ethiopian date lists use Amharic month names.
- Tests: `packages/shared/test/i18n.test.ts` (12), `packages/api/test/language.int.test.ts` (4), 1 signup test, `e2e/language.e2e.ts` (browser tests run with `AMHARIC_UI=on`). The tenancy suite covers the new route automatically.
- Left for step 2: the 8 direct `fmtDate()` / `fmtDateTime()` calls take the language when their screens move to `t()`; "ETB" in the screens becomes `t('money.currency')`; load only the user's dictionary in the browser once `am.ts` is big (a dynamic import).

### Step 2 as built (session 30, D-151)
- `t(key, values)` from `apps/web/src/lib/i18n.tsx` everywhere in the web app (not a hook); the provider redraws all screens when the language changes. `useT()` removed.
- ≈1,400 texts moved by a one-time script into ≈940 keys in `packages/shared/src/i18n/en.ts` (`<screen>.<words>`, shared texts under `common.`), then fixed by hand: sentences that had a text inside a value, plurals ("1 sale" / "3 sales") as functions, the import confirmation as one full sentence per kind, CSV column names in `<code>` kept English. Module label lists became functions (`STATUS_LABEL()`).
- `am.ts` = English + `amWritten` until step 4 (D-151 point 4).
- ESLint `ezitrd/no-screen-text` on for `apps/web/src/**/*.tsx` (`eslint-local/no-screen-text.js`, unit test `no-screen-text.test.ts`).
- `fmtDate()` / `fmtDateTime()` follow the screen language by default.
- Left for later steps: "ETB" inside texts becomes "ብር" in the Amharic texts (step 4, nothing to change in code); load only the user's dictionary in the browser once `am.ts` is full (step 4/5); the generated keys are readable but some are long (`salesReturns.doc.returnPostedTheCustomerIs`): they can be renamed any time, TypeScript finds every use.
- `app/layout.tsx` page title and description (browser tab, "EziTrd") stay English.

### Step 4 as built (session 32)
- Glossary (step 0, draft): `docs/plans/amharic-glossary.md`; words marked **check** for the owner.
- `am.ts` is a full `Dictionary` again (all ≈970 keys in Amharic; `amWritten` and the English fallback removed), so TypeScript lists any key without an Amharic text.
- Tests (`packages/shared/test/i18n.test.ts`): every Amharic text has Ethiopic letters (6 deliberate exceptions: SKU, TIN, PCS, an example CSV path); every `{value}` of the English text is kept; plural functions show their number.
- Found by looking at the Amharic screens: three label lists were made once when the code loaded, or were plain strings the ESLint rule cannot see (dashboard periods, payment-method dropdown, reminder names in Settings). Now in the dictionaries.
- `e2e/language.e2e.ts` signs in on the Amharic sign-in page (`signInAs(..., 'am')`), checks the menu has no English names and every main screen's heading is Amharic, and saves screenshots to `test-results/language/`.
- **Still English in Amharic until step 3:** messages from the server (errors, "Too many attempts"), reminder titles in the notification list and the daily email, emails. Role names ("Admin") are data. Date fields (`mm/dd/yyyy`) follow the browser's language.

## 5. Risks (blunt)

- **The landing site already promises it.** Its FAQ says "EziTrd is available in English and Amharic". Today only the landing site is. Until step 5 is done, either change that answer (for example "The website is in Amharic; the app follows soon") or accept that a customer may sign up for Amharic and get English. This goes on the launch list next to "pay online with Chapa".

- **Bad Amharic hurts more than none.** A screen with stiff or wrong wording makes the product look foreign. Hence the glossary first, a native review, and the hidden switch.
- **Text grows in every later phase.** Every screen built before step 2 is more to move later. After step 2, new screens are written with `t()` from day one, and the ESLint rule enforces it. **Recommendation: do steps 1–3 soon**, even if the Amharic text itself waits for the reviewer.
- **Two languages = twice the checking.** Every future screen change needs the Amharic text too, and a short look in Amharic. The build fails on a missing key, so this cannot be forgotten, but it costs a little time on every change.
- **Memory (512 MiB app, D-136):** both dictionaries in the server ≈ 1 MB. Not a concern; we measure it in step 5 anyway.
- **Legal:** whether an invoice must be in Amharic, or in both languages, is a legal / tax fact. **OPEN**, to ask the accountant together with Q15. Not decided here.

## 6. What the owner needs to answer (Q22 in docs/08)

1. **Who reviews the Amharic?** One native speaker, ideally someone who works in trade or bookkeeping. Without that person, Amharic stays hidden.
2. **When?** Recommendation: steps 1–3 now (no visible change, prevents rework), steps 4–5 as soon as the reviewer is available, ideally before the paid launch, because the landing site already promises Amharic.
4. **The landing FAQ** ("available in English and Amharic"): change the wording until the app is in Amharic, or leave it?
3. **Accountant:** must printed invoices be in Amharic or bilingual? (together with Q15)
