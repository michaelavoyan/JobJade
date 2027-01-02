# Server architecture

> **Optional.** The product is the local-first site in [`WEB.md`](./WEB.md).
> This server powers the optional Node page and engine HTTP tests; the CLI and
> scheduler run without it, and the site does not use it.
>
> The local server and browser worker are transport adapters around the same
> backend (`src/engine/api.ts`) and canonical route list (`src/shared/api-routes.ts`),
> so routes, state, settings, export/import and run summaries stay in parity.
> The CLI-only `profile` command is intentionally not exposed over HTTP.

Diagrams only. For the engine see [`ENGINE.md`](./ENGINE.md); for the package
rules see [`../AGENTS.md`](../AGENTS.md).

---

## 1. Topology

```
        browser (127.0.0.1 / localhost only)
                │
                │  HTTP + one SSE stream
                ▼
    ┌────────────────────────────┐
    │   src/server/server.ts     │
    │                            │
    │  origin guard   static     │
    │  Node API adapter   SSE    │
    └───────┬────────────┬───────┘
            │            │
            │ serves     │ calls
            ▼            ▼
    ┌────────────┐  ┌────────────────────┐
    │  dist/ui   │  │ engine/api.ts      │
    │  the built │  │ shared API backend │
    └────────────┘  └───────┬────────────┘
                            ▼
                     ┌──────────────┐
                     │  storage/db  │
                     └──────────────┘
```

The server is an HTTP transport adapter: it serves files, validates requests,
runs SSE on the shared backend, and delegates every JSON, upload, export and
import route to `engine/api.ts` through the Node adapter (`server/api-adapter.ts`).

---

## 2. Routes

```
  read-only                         writes                        stream
 ┌────────────────────────┐  ┌────────────────────────────┐  ┌────────────────┐
 │ GET /                  │  │ POST /api/cv?name=<file>   │  │ GET /api/run   │
 │ GET /assets/*          │  │ POST /api/market            │  │   ?action=…    │
 │ GET /api/state         │  │ POST /api/field             │  │                │
 │ GET /api/jobs          │  │ POST /api/regions           │  │ Server-Sent    │
 │ GET /api/health        │  │ POST /api/remote-abroad     │  │ Events:        │
 │ GET /api/decisions     │  │ POST /api/interests         │  │   log          │
 │ GET /api/learning      │  │ POST /api/feedback          │  │   done         │
 │ GET /api/companies     │  │ POST /api/undo              │  │                │
 │ GET /api/settings      │  │ POST /api/discover          │  │                │
 │ GET /api/export        │  │ POST /api/learning/         │  │                │
 │                        │  │        constraint           │  │                │
 │                        │  │ POST /api/reset             │  │                │
 │                        │  │ POST /api/companies/sync     │  │                │
 │                        │  │ POST /api/settings           │  │                │
 │                        │  │ POST /api/import             │  │                │
 └────────────────────────┘  └────────────────────────────┘  └────────────────┘
        │                              │                           │
        ▼                              ▼                           ▼
   read with queries           validate, then write          call + stream
```

Twenty-three API endpoints in the canonical `shared/api-routes.ts` contract,
plus the built page and its hashed assets. Writes are only ever in response to
an explicit user action. The local server transports requests to the shared
`engine/api.ts` backend; it holds no route-specific domain logic.

`GET /api/decisions` returns every hidden decision; with `?q=<free text>` it
returns hidden jobs related to the query (title, company, note, locations,
description and stage, with English stemming, abbreviation/role aliases and a
one-way JavaScript→related-technology expansion), ranked by relevance. An
empty/whitespace `q` returns the full list; queries are trimmed and truncated to
120 characters. Search hits add `matches`: structured `{ field, segments }`
display evidence for matched title/company text plus bounded context snippets
from note, location, description or stage when those fields explain query terms
not already shown in title/company. Shared contract constants in
`shared/api.ts` bound each context entry to 140 characters (560 aggregate across
the four context fields) and shared validation enforces those limits and
non-empty `{ text, matched }` runs, not HTML; the unfiltered response shape is
unchanged. `POST /api/undo` takes either
`{ "jobId": "…" }` or `{ "all": true }`; the second clears every decision in one
transaction and returns the count.

`POST /api/cv` accepts only `.pdf`, `.docx`, `.md` or `.markdown` filenames up
to 12 MB; the filename is sanitized before use. DOCX archives are bounded in
entry count and unpacked size.

### Local company-index sync

`POST /api/companies/sync` refreshes the local Node directory from the published
signed index. The Node adapter fetches `PUBLISHED_INDEX_ORIGIN/api/companies?market=<CC>`
(default `https://jobjade.com`, timeout `INDEX_SYNC_TIMEOUT_MS`, default 10000
ms), verifies the Ed25519 signature, age and market with `INDEX_PUBLIC_KEY`, and
merges a newer snapshot through the shared engine sync. Missing boards enter
enabled; existing boards keep their local enabled/misses state. Without a key
or when the origin is unavailable the route returns the active local board
count in `boards`, with a `reason` and a machine-readable `code`, and the page
keeps its current directory or scans; `GET /api/companies` remains empty on the
local server. The same helper is available in the CLI:
`npm run sync-index` imports explicitly (and fails clearly when the key is
missing or the index is unavailable), while `npm run run` and `npm run collect`
attempt a best-effort sync first. Disable automatic sync with
`SYNC_PUBLISHED_INDEX=0` or `--no-index-sync`; copy the public key from the
repository variable into local `.env`.

---

## 3. A run, over SSE

```
 browser                server                  engine/api.ts
    │                      │                          │
    │ GET /api/run?action  │                          │
    ├─────────────────────▶│  shared Backend.run      │
    │                      ├─────────────────────────▶│  plan · collect · score
    │  event: log          │◀──── emit(log) ──────────│  (in process)
    │◀─────────────────────│                          │
    │  event: done         │◀──── emit(done) ─────────│  summary
    │◀─────────────────────│                          │
    │                      │  res.end()               │
    ▼                      ▼                          ▼
```

The browser worker uses the same `Backend.run` method in its worker, so action
allowlisting, progress events and summary shapes cannot drift. Cancelling the
HTTP connection calls `Backend.cancel()`; the CLI commands remain separate
entry points for terminals and schedules.

---

## 4. Request lifecycle

```
        request
           │
           ▼
   ┌──────────────────────────┐  no   ┌──────────────┐
   │ host + origin + metadata │──────▶│ 403 refused  │
   │ same-origin?             │       └──────────────┘
   └───────────┬──────────────┘
               │ yes
               ▼
   ┌───────────────┐   no    ┌──────────────┐
   │ static file?  │────────▶│ /api route?  │
   └───────┬───────┘         └──────┬───────┘
           │ yes                    │ yes
           ▼                        ▼
   path whitelisted?        method + params validated
   (no traversal)           JSON POSTs require
           │                 application/json
           ▼                        │
      send file                     ▼
                            engine / storage
                                   │
                                   ▼
                             JSON, no-store
```

Anything else is `404`. Oversized bodies are `413`. Every JSON response
carries `cache-control: no-store`, because the page's whole job is showing
fresh results.

**The origin guard exists because `127.0.0.1` stops the network, not the
browser.** Without it, any website could POST to the local server — and
`GET /api/run` starts a paid run. Requests must arrive at `127.0.0.1` or
`localhost`, `Sec-Fetch-Site` (when present) must be same-origin, and `Origin`
(when present) must match the host. Requests without those headers — `curl`, a
script — are allowed.

---

## 5. Boundaries

```
  ui  ──HTTP──▶  server  ──▶  engine  ──▶  storage
                    │
                    └─ must not contain: filtering, scoring, parsing
```

`tests/structure.test.ts` enforces that the server imports the engine and the
storage but nothing imports the server except the entry points.
