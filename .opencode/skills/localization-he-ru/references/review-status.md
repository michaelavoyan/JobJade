# Hebrew / Russian / Georgian review status

Current status: **reviewed and approved** per owner confirmation (2026-12-18); the three local-storage error strings, ten area-filter strings, 51 US state labels, four state-group controls, seven area-picker strings, updated search/filters hint and two remote-abroad checkbox/error strings added 2026-12-19 were reviewed and approved by the owner on 2026-12-20; the Hosting privacy paragraph update for first-run market detection added 2026-12-20 is a draft translation pending native review; the 2026-12-27 privacy paragraph update for browser storage keys is a draft translation pending native review; the 2026-12-28 market coming-soon label template (`{label} (coming soon)`), the 25 user-facing toast/run/env/aria and Settings/Support label strings added for localization cleanup, and the 2026-12-28 collection freshness/progress/remaining strings (`Reading job boards — {done} of {total} companies, {postings} postings so far`, `Reading job boards — {done} of {total} sources, {postings} postings so far`, `Completed batches are saved; the next search continues from there.`, `{count} to check on the next search`, `{count} to check on the next search.`), the 2027-01-01 remote-area checkbox label (`Include remote roles outside my selected areas (same country only)`), the 2027-01-01 area-stage helper note (`No area selected means all areas. Unknown locations are kept when country matches.`), the 2027-01-01 work-mode filter and hint labels (`Hybrid`, `hybrid`), the 2027-01-01 minimum-score empty-state message (`No posting scored {min}% or above — press Find jobs to try again.`), the 2027-01-02 hidden-search placeholder (`Search title, skills or company`), and the 2027-01-02 hidden-search match context labels (`Your note:`, `Location:`, `Stage:`, `Showing {shown} of {total} hidden`) are draft translations pending native review. The 2027-01-02 factual deletion of the false “CV file stays in the browser” sentence from the Hebrew, Russian and Georgian landing pages (`/he/`, `/ru/`, `/ka/` in `src/shared/seo-pages.ts`) is pending owner/native confirmation; it removes a false storage claim and introduces no new translated wording. The old `Search company or title` key was replaced by the hidden-search placeholder; the old `Remote only` key was removed earlier when its approved `Remote` key was reused.
Individual reviewer names and screen-by-screen checklists are not recorded in
this repository.

| Area | File(s) | Status |
|---|---|---|
| UI dictionary (Hebrew/Russian) | `src/ui/i18n/he.ts`, `src/ui/i18n/ru.ts` | Reviewed and approved through 2026-12-20 (owner confirmation, 2026-12-18; 2026-12-19 additions confirmed 2026-12-20); 417 keys with placeholder parity, including the 2026-12-20 Hosting paragraph, 2026-12-27/2026-12-28 additions, 2027-01-01 remote-area label, area-stage helper note, work-mode filter and hint labels (`Hybrid`, `hybrid`), minimum-score empty-state message, hidden-search placeholder and hidden-search match context labels that remain drafts pending native review. |
| UI dictionary (Georgian) | `src/ui/i18n/ka.ts` | Reviewed and approved through 2026-12-20 (owner confirmation, 2026-12-18; 2026-12-19 additions confirmed 2026-12-20); 417 keys with placeholder parity, including the 2026-12-20 Hosting paragraph, 2026-12-27/2026-12-28 additions, 2027-01-01 remote-area label, area-stage helper note, work-mode filter and hint labels (`Hybrid`, `hybrid`), minimum-score empty-state message, hidden-search placeholder and hidden-search match context labels that remain drafts pending native review. |
| Legal copy translations | `he.ts`, `ru.ts`, `ka.ts` entries for `src/shared/legal.ts` | Reviewed and approved (owner confirmation, 2026-12-18); 2026-12-20 Hosting privacy paragraph update and 2026-12-27 browser-storage sentence update are drafts pending native review. |
| Public landing pages | `/he/`, `/ru/`, `/ka/` in `src/shared/seo-pages.ts` | Reviewed and approved; indexable and in the sitemap. 2027-01-02 factual sentence deletion removing the false CV-file-storage claim is pending owner/native confirmation; no new translated wording was added, so the pages remain indexable. |
| Guide translations | `src/ui/components/Guide.tsx` keys | Reviewed and approved (owner confirmation, 2026-12-18). |

## How to record future reviews

After changing translation copy, have a native speaker review the changed
screens or docs, then record the reviewer name/initials, date and scope covered
here. Do not mark a whole dictionary reviewed for fixing one label.

## Known items to re-check on future edits

- Russian `Applied` / stage labels and status verbs.
- Russian literal participle/adjective translations (for example old “Done”
  wording).
- Hebrew wording for job-search concepts where a literal word means an object
  or sport (Matches was the original example).
- RTL mixed-direction lines: footer copyright, counts/percentages and URLs.
- Georgian: naturalness of UI verbs/status messages, legal paragraphs and the `/ka/` landing copy.
