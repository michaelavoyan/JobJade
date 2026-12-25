# Contributing to JobJade

JobJade is a local-first, source-available project. Contributions are welcome,
but every accepted contribution must be compatible with the project's license
and contributor terms.

## Before you start

Read [`LICENSE`](LICENSE), [`NOTICE`](NOTICE) and [`CLA.md`](CLA.md). By
opening a pull request you confirm that:

- your contribution is your original work, or you have permission to submit it;
- you agree to the terms in `CLA.md`; and
- you include this statement in the PR description:

```text
I have read and agree to the JobJade Contributor License Agreement in CLA.md.
```

If your contribution contains third-party material, identify it and its license
in the PR.

## Project constraints

- Use public APIs or licensed feeds. Do not add scrapers or bypass rate limits.
- Do not include credentials, tokens, personal data or real CVs in commits,
  fixtures or logs.
- Keep user data local-first and avoid adding telemetry that identifies users or
  sends CV/job content.
- Keep the four UI dictionaries (`en`, `he`, `ru`, `ka`) aligned. Translations
  are drafts until reviewed.
- Add or update tests for behavior changes. Do not delete or skip tests to make
  a check pass.
- Do not commit `config/`, `out/`, `dist/`, `.env` or local databases.

## Running checks

```bash
npm test
npm run test:ui
IS_SETTINGS_ON=true npm run build:web
IS_SETTINGS_ON=true npm run test:web
```

The production web build must not emit source maps. Internal code is minified;
do not add debug identifiers, local paths or test credentials to production
output.

## Security and responsible disclosure

Do not open a public issue for a vulnerability or exposed credential. Rotate the
affected credential first, then contact the maintainer privately through GitHub
or another channel listed in the repository profile.

## Pull requests

Keep changes focused, explain the motivation and verification in the PR
description, and squash/rebase as requested. A maintainer may decline a
contribution that conflicts with the project's license, privacy model or
security constraints even if the tests pass.
