# Curated public board seeds

Seed files list public board locators for ATS platforms that cannot be
discovered by guessing a company slug:

- `seeds/il-boards.json` — Israel market
  - **Comeet:** company UID + the company's public Careers API token (the same
    token published by the employer's public careers page).
  - **Workday:** public `host/site` pair (for example
    `nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite`).

Rules:

- Only public board locators belong here. Never put a private key, API secret
  or personal data in a seed file.
- Every entry is validated by `loadSeedBoards` before the build; malformed,
  duplicate or unsupported entries fail the index build.
- Weekly `company-index` builds read the file and include verified boards in
  the signed market index; `npm run audit:index -- --market IL` shows coverage.
- To add an employer, verify its public board endpoint first and append one
  entry. A Workday seed stays when its board is alive globally but has zero
  roles in the market; remove entries when an employer closes, changes its
  board, or the board is definitively dead or empty without the market filter.
