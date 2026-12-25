---
name: localization-he-ru
description: Localize JobJade UI, legal and site content into Hebrew, Russian and Georgian with product context, a canonical glossary, RTL/plural QA and native-review gates. Use before changing src/ui/i18n/he.ts, ru.ts or ka.ts, any component string passed to t(), src/shared/legal.ts translations, or the /he/, /ru/ and /ka/ static pages.
---

# Hebrew, Russian and Georgian localization for JobJade

JobJade translations are product copy, not word-for-word substitutions. A
wrong literal translation changes meaning (for example, “Matches” became
“matchsticks” in Hebrew and “sports matches” in Russian). Follow this workflow
for every Hebrew, Russian or Georgian string change.

## Before translating anything

1. Read `references/glossary.md` and `references/qa-checklist.md`.
2. Read `references/review-status.md` to see what a native speaker has
   actually reviewed. Never describe unreviewed copy as reviewed.
3. For each English key, find where it is rendered (`rg "the key" src/ui`).
   Know the UI role: heading, button, status, tooltip, dialog, empty state,
   error, or legal paragraph. Translate the meaning in that context.
4. Keep the English key unchanged. Update `he.ts`, `ru.ts` and `ka.ts` together;
   never change one dictionary without the others. All dictionaries must keep
   the same keys with placeholder parity (`tests/i18n.test.ts`).

## Translation rules

- Use the glossary terms consistently. Product concepts beat literal words:
  job-search “Matches” is **התאמות / Совпадения**, never גפרורים / Матчи.
- Write natural UI Hebrew/Russian/Georgian, not English word order. Buttons use
  short imperatives; statuses and empty states read like product copy.
- Preserve every `{placeholder}` exactly. Do not invent, rename or drop
  placeholders; placeholders must match the English key.
- Keep the brand **JobJade** in Latin script. Keep platform names and other
  proper names as product/brand names, not literal dictionary words.
- Hebrew: right-to-left layout; check icon order, punctuation, numbered/Latin
  fragments and mixed-direction lines. Wrap inherently LTR fragments in
  `dir="ltr"` in markup when bidi reorders them (for example `© 2026 …`).
- Russian: choose natural case/plural forms for the number/context; do not
  translate English adjectives literally (e.g. “Applied” is not “Прикладной”).
- Georgian: LTR, `lang="ka"`; write natural Georgian rather than literal
  English. “Matches” is შესაბამისობები (not მატჩები, sports matches), and
  “Applied” is გაგზავნილია (not გამოყენებული, used/applied science).
- Do not translate legal paragraphs by changing only one side: `src/shared/legal.ts`
  strings are dictionary keys too. Update `he.ts`, `ru.ts` and `ka.ts` together
  and keep the shared privacy/terms dialogs in sync.
- Do not overwrite a translation a native reviewer has signed off on with
  generated copy. If a key changes meaning, flag it for review.

## Review gate

- Machine-generated copy is a **draft** until a native Hebrew/Russian/Georgian
  speaker reviews the actual screen. Record sign-off (or the lack of it) in
  `references/review-status.md`.
- The current `/he/`, `/ru/` and `/ka/` landing pages are reviewed, approved,
  indexable and in the sitemap. Future unreviewed translations start in
  `DRAFT_PATHS` (`noindex`, no sitemap entry) until native sign-off; do not mark
  them reviewed without it.
- When adding a new locale or changing system-language detection, remember the
  app uses `en`, `he` (`iw` alias), `ru`, `ka`, and falls back to English. Do not
  auto-switch mid-session.

## Checks before opening a PR

1. Key parity and placeholder parity: `npm test` (covers `tests/i18n.test.ts`).
2. UI language switching and component copy: `npm run test:ui`.
3. Build the web app: `IS_SETTINGS_ON=true npm run build:web`.
4. If UI/layout changed, run `IS_SETTINGS_ON=true npm run test:web`.
5. Visual spot-check the changed screens in Hebrew (RTL), Russian and Georgian
   at desktop and mobile widths; check truncation, alignment, heart/icon order,
   footer/copyright bidi, dialogs and loading states.
6. PR must state: keys changed, glossary decisions, what was verified, and who
   (native speaker) still needs to review it. Never claim native review that did
   not happen.
