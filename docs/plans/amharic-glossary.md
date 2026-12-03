# Amharic glossary (D-149, plan step 0/4)

**DRAFT by Claude, session 32 (2026-12-01).** The owner is the native reviewer (Q22). Change a word here first,
then in `packages/shared/src/i18n/am.ts` (search for the old word: it must change on every screen at once).
Words follow the landing site (`apps/web/public/site/assets/i18n-am.js`) where it already had one.

## Style

- Sentences: polite form (እርስዎ): "ያስገቡ", "ይምረጡ", "ይሞክሩ".
- Buttons: short command, as on most Amharic software and the landing site ("ቀጥል"): "አስቀምጥ", "ሰርዝ", "መዝግብ".
- Money: "ብር" after the number: "1,200.00 ብር". Ordinary digits, no Ge'ez numerals.
- Kept as they are (traders use them): SKU, TIN, PCS/BOX unit codes, FIFO, CSV, ZIP, Excel, ABC.

## Core words

| English | Amharic | Note |
|---|---|---|
| item / items | ዕቃ / ዕቃዎች | landing |
| category | ምድብ | landing |
| menu (open / close) | ምናሌ (ክፈት / ዝጋ) | **check** (phone menu button, D-155) |
| attribute | ባሕሪ / ባሕሪያት | **check** |
| unit (of measure) | መለኪያ | |
| base unit | መሠረታዊ መለኪያ | |
| pieces | ፍሬ | |
| store | መጋዘን | landing |
| stock | ክምችት | landing |
| opening stock | የመጀመሪያ ክምችት | landing |
| batch | ጭነት | landing ("በጭነት ዋጋ") — **check**: a batch from an opening adjustment is not a shipment |
| landed cost | የደረሰበት ወጪ | **check** |
| additional costs | ተጨማሪ ወጪዎች | freight የጭነት ማጓጓዣ, customs duty የጉምሩክ ቀረጥ, clearing የማስለቀቂያ ወጪ |
| purchase | ግዢ | landing |
| purchase order | የግዢ ትዕዛዝ | landing |
| receive goods | ዕቃ ተረከብ | |
| sale | ሽያጭ | landing |
| cash sale / credit sale | የጥሬ ገንዘብ ሽያጭ / የዱቤ ሽያጭ | landing (ዱቤ) |
| credit limit | የዱቤ ገደብ | landing |
| customer | ደንበኛ | landing |
| vendor | አቅራቢ | |
| customer group | የደንበኛ ቡድን | landing |
| transfer | ዝውውር | landing |
| in transit | በጉዞ ላይ | |
| adjustment | ማስተካከያ | |
| return (customer) | የደንበኛ ተመላሽ | landing (ተመላሽ) |
| return to vendor | ለአቅራቢ ተመላሽ | |
| credit (on a return) | ክሬዲት | **check**: English word kept on purpose |
| payment | ክፍያ | |
| money in / money out | ገቢ / ወጪ | |
| on account (not allocated) | በሂሳብ ላይ (ያልተያዘ) | **check** |
| allocate | ያዝ (ክፍያ ለሰነድ መያዝ) | **check** |
| receivables | ተሰብሳቢ ሂሳብ | |
| payables | ተከፋይ ሂሳብ | |
| statement | የሂሳብ መግለጫ | |
| balance | ቀሪ ሂሳብ | |
| overdue | ጊዜው ያለፈ | |
| aging | የዕዳ ዕድሜ (the report: የዕዳ ዕድሜ ሪፖርት; not ያረጁ, which would leave out debts not yet due) | landing; kept 2026-12-03 after the owner asked |
| due date | የክፍያ ቀን | |
| invoice (customer) | ደረሰኝ | landing — legal name of a tax invoice is OPEN (Q15) |
| draft | ረቂቅ | |
| post (a document) | መዝግብ / ተመዝግቧል | **check**: "አጽድቅ" is the other candidate |
| posted | የተመዘገበ | |
| cancel (a posted document) | ሰርዝ / የተሰረዘ | |
| cancel (close a dialog) | ተወው | **check** |
| void (a payment) | ውድቅ | |
| tax | ታክስ | |
| VAT | ተ.እ.ታ | landing |
| withholding tax | ተቀናሽ ግብር | **check**: traders also say "ዊዝሆልዲንግ" |
| tax rate | የታክስ መጣኔ | |
| gross margin / margin | ጠቅላላ ትርፍ / ትርፍ | |
| revenue | ገቢ | |
| fast movers | በፍጥነት የሚሸጡ | |
| slow / dead stock | የዘገየ / የቆመ ክምችት | **check** |
| reorder level / minimum | የእንደገና ማዘዣ ደረጃ / ዝቅተኛ | |
| dashboard | ዳሽቦርድ | |
| report | ሪፖርት | |
| reminder | ማስታወሻ | landing |
| settings | ቅንብሮች | |
| user | ተጠቃሚ | landing |
| role | ሚና | landing |
| workspace | የስራ ቦታ | landing |
| sign in / sign out | ግባ / ውጣ | |
| password | የይለፍ ቃል | |
| import / export | አስገባ / አውርድ | |
| active / inactive | በስራ ላይ / የቆመ | |
| deactivate / reactivate | አቁም / እንደገና አስጀምር | |
| logo | አርማ | |

## Points for the reviewer

1. Daily email time: written as "ከጠዋቱ 1:00 (07:00)", Ethiopian clock with the international time in brackets.
2. Words marked **check** above are the ones Claude was least sure of.
3. Print pages (invoice, purchase order) are translated but their legal wording is OPEN (Q15, accountant).
