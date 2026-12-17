# Hebrew / Russian review status

Current status: **draft / machine-assisted copy; no native-speaker sign-off
recorded in this repository.**

| Area | File(s) | Status |
|---|---|---|
| UI dictionary | `src/ui/i18n/he.ts`, `src/ui/i18n/ru.ts` | Draft; needs native review screen by screen. Known literal defects have been corrected individually (for example Matches → התאמות / Совпадения), but that is not a full review. |
| Legal copy translations | `he.ts`, `ru.ts` entries for `src/shared/legal.ts` | Draft; requires native/legal review before relying on it. |
| Public docs drafts | `/he/`, `/ru/` in `src/shared/seo-pages.ts` | `noindex` drafts outside the sitemap until native review. |
| Guide translations | `src/ui/components/Guide.tsx` keys | Draft; review with the welcome dialog visually. |

## How to record review

When a native speaker reviews an area, replace the status with the reviewer
name/initials, date and scope covered (screens/docs reviewed), and keep the
remaining gaps explicit. Do not mark a whole dictionary reviewed for fixing one
label.

## Known items to re-check first

- Russian `Applied` / stage labels and status verbs.
- Russian literal participle/adjective translations (for example old “Done”
  wording).
- Hebrew wording for job-search concepts where a literal word means an object
  or sport (Matches was the original example).
- RTL mixed-direction lines: footer copyright, counts/percentages and URLs.
