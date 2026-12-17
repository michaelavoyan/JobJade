# Hebrew/Russian/Georgian localization QA checklist

Run through this for any string, component or layout change that affects
Hebrew, Russian or Georgian.

## Text and schema

- [ ] `he.ts`, `ru.ts` and `ka.ts` have the same keys, in the same order.
- [ ] Every `{placeholder}` in the English key appears unchanged in all
      translations; no extra placeholders.
- [ ] No empty values; brand names stay JobJade/Latin; no English leftovers
      unless intentionally product names.
- [ ] Domain terms match `glossary.md`; no known wrong literals
      (גפרורים, Матчи, Прикладной, Сделанный).
- [ ] Number/plural text reads naturally in Russian for the actual count
      (1, 2–4, many); Hebrew labels keep natural gender/imperative style.

## Hebrew RTL

- [ ] `<html lang="he" dir="rtl">` is applied before render; no LTR flash.
- [ ] Footer copyright/version line is `dir="ltr"` and reads
      `© 2026 Michael Avoyan · vX.Y.Z` (not reversed).
- [ ] Icons, hearts, separators, badges and action buttons keep their logical
      order; text alignment matches the rest of the page.
- [ ] Mixed Hebrew/English lines, numbers, URLs and placeholders render in the
      intended order.

## Russian

- [ ] `<html lang="ru" dir="ltr">`.
- [ ] Button labels fit controls/dialogs at mobile width.
- [ ] Status/error messages are full sentences in natural Russian, not
      word-for-word English.

## Georgian

- [ ] `<html lang="ka" dir="ltr">`.
- [ ] Natural Georgian wording, not literal English; Matches = შესაბამისობები,
      Applied = გაგზავნილია.
- [ ] Long Georgian compound words do not overflow buttons or cards at mobile
      width.

## Screens

Check desktop (≈1280px) and mobile (≈390px):

- [ ] Header, subtitle, language menu, Settings entry and support button.
- [ ] First-visit welcome guide and its scrollable body.
- [ ] CV step, What/Where/Also open to steps, Find jobs/status, run panel.
- [ ] Matches heading, hint, preview prompt/results, cards, empty/error states.
- [ ] Settings: Appearance, Your data, About, support dialog, privacy/terms.
- [ ] Footer and static `/he/`, `/ru/` or `/ka/` page if touched.

## Commands

```bash
npm test
npm run test:ui
IS_SETTINGS_ON=true npm run build:web
IS_SETTINGS_ON=true npm run test:web
```

Update `review-status.md` after a native review; otherwise keep the PR's
"not verified" section explicit about what a native speaker still needs to
check.
