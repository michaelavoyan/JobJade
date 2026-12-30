# Live market validation

`npm run validate:market` runs a bounded, **real** end-to-end validation for one
or every market template. It is generic: countries are discovered from
`templates/market.*.yaml`, so adding `market.<cc>.yaml` makes that country
available with no workflow or script change.

## What it runs

For each country, in a throwaway config directory and SQLite database:

1. Loads the market template (`country`, currency, period, enabled sources).
2. Generates a real search plan from a fixed validation profile with the
   configured model.
3. Fetches the live signed company index (`/api/companies?market=<CC>`), verifies
   the signature when `INDEX_PUBLIC_KEY` is set, and seeds a bounded, diverse set
   of boards across ATS platforms.
4. Collects live postings from every enabled source (company ATS boards plus
   feeds such as RemoteOK, Adzuna, Jooble, USAJOBS).
5. Runs the deterministic prefilter (country/region/remote, titles,
   authorization, pay floor, duplicates) and records reject reasons.
6. Scores a bounded sample of eligible postings with the real model.
7. Renders the real digest and writes the report and digest markdown.

The throwaway directory and database are always removed; controls are restored.

## CLI

```bash
npm run validate:market -- --list
npm run validate:market -- --market US
npm run validate:market -- --all
```

Useful flags (defaults in parentheses):

| Flag | Meaning |
|---|---|
| `--market <CC>` | One market code (repeatable or `--market=US`) |
| `--all` | Every `templates/market.*.yaml` |
| `--list` | Print available market codes as JSON |
| `--max-boards <n>` | Boards seeded from the company index (3) |
| `--max-jobs <n>` | Postings kept after collection, round-robin by source (80) |
| `--score-limit <n>` | Eligible postings sent to the real model (4) |
| `--report-dir <dir>` | Report directory (`out/validation`, gitignored) |
| `--base-url <url>` | Company-index host (`https://jobjade.com`) |

Environment: a configured LLM (`OPENCODE_API_KEY` / `ANTHROPIC_API_KEY` /
`DEEPSEEK_API_KEY` / `OPENAI_API_KEY` plus `LLM_MODEL`), `INDEX_PUBLIC_KEY`
(signature verification; recommended), and optional source keys
(`ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_KEY`, `USAJOBS_API_KEY`,
`USAJOBS_USER_AGENT`). Local runs load `.env`, like the rest of the CLI.
Missing source keys skip that source with
a warning; missing model configuration fails validation.

Reports are written to `<report-dir>/<code>.json` (plus `<code>.digest.md`).
Each report has `ok`, per-stage `checks`, counts, reject reasons, per-source
counts, errors, warnings, tokens/cost and failures. The command exits non-zero if
any market fails.

## GitHub Actions

`.github/workflows/validate-market.yml` runs weekly (Sunday 06:17 UTC, after
the weekly company-index build) and on manual dispatch, because it spends real
model/source quota:

- a setup job resolves the matrix from `templates/market.*.yaml`, or takes one
  market code from the optional `market` input;
- one validation job per country, with `fail-fast: false`, per-market
  concurrency and a 45-minute timeout;
- per-step secrets: `OPENCODE_API_KEY`, `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`,
  `JOOBLE_KEY`, `USAJOBS_API_KEY`, `USAJOBS_USER_AGENT` and variables
  `LLM_MODEL` / `INDEX_PUBLIC_KEY`;
- the report JSON is printed even when validation fails.

Scheduled runs validate every country template. Run it manually from
**Actions → validate-market → Run workflow**, optionally entering a market code.
