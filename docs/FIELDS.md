# Target and tracks

The target is planned from the CV. There is no field selector. The shipped
starter presets (`FIELDS`) and `templates/tracks.yaml` are only fallbacks and
defaults for no-plan/hand-written paths; a planned run uses the plan's field,
tracks, segments and filter policies.

## The run plan

After a CV is read, one model call proposes a plan:

- **field** — label, context and the titles that belong to another function
- **tracks** — 1–4 searches, each with a label, a level brief, weights,
  lowercase `title_include` / `title_exclude` phrases, and three token sets:
  `level_tokens` (manager, lead, head, director), `domain_tokens` (mobile,
  platform, frontend) and `function_tokens` (engineering, technology, software).
  A title passes a track when it carries a level token plus a domain or function
  token, so a senior title in another function — VP Finance, Director of
  Marketing — does not pass on its level word alone.
- **segments** — 0–3 employer industries from the shared taxonomy; they narrow
  which catalog boards are collected
- **filters** — location, seniority and pay policy, in prose
- **sources** — recorded as the adapters the build implements. The model cannot
  choose a subset: a plan naming one platform would silently skip the rest

Web-search discovery was removed; the plan no longer contains discovery queries.
The reply is validated: usable tracks only, 2–20 phrases per list, clamped
weights, sources restricted to implemented adapters, segments limited to the
shared taxonomy, and any track exclusion contained in one of its own include
phrases dropped. Plans are written to `config/run-plan.json`. A run generates a
plan when the CV or the market changed since the last one, and reuses it
otherwise — the prompt would be identical, so asking again only adds a minute.
"The market" means the country, the currency and period, the country names, the
cities and which adapters are enabled. `REPLAN=1` forces a fresh plan.
The stored plan is both the input and the audit record.

The plan is built at the start of a run, not at CV upload: an upload is one
model call (the extraction), and the target is decided when it is first needed.

A second call audits the exclusions: given the CV, the field and the current
list, the model adds the phrases it missed — corporate IT and MIS, support and
help desk, security administration — and never an engineering role. Additions
only, phrases validated against bare role words, and a failed audit keeps the
plan. The merged list is shown under **What** when diagnostics are on.

## What the plan controls

| Stage | Uses |
|---|---|
| Collection scope | plan segments select matching catalog boards (plus unclassified boards; all boards fallback) |
| Keyword feeds | plan field and track labels drive Jooble-style feeds |
| Scoring | every prefilter survivor, for every enabled track |
| Scoring prompt | plan field label and context; plan track briefs |
| Learning scope | plan tracks |
| Sources | every adapter the market enables; the plan records them, it cannot narrow them |

## What remains deterministic

The plan defines policy; the code executes it.

- ATS adapters and parsers — the model cannot invent a new one at runtime
- the plan schema and validation
- hard caps on boards, batches and tokens
- location, seniority and pay gates, in code
- the scoring rubric

The prose filter policies are stored and passed as context; they are not yet
compiled into executable rules. That is the remaining gap between “the model
plans” and “the model executes”.

## Without a CV

There is no target. The What step says so, no tracks exist, and a run cannot
start. Upload a CV first; that is the only source of a target.

## Limits

- Non-deterministic: two runs can produce different plans; the stored plan is
  the only record of what ran.
- Cost: two model calls when the plan is rebuilt (plan, then exclusion audit);
  a reused plan costs none. Scoring is separate.
- A wrong plan can be corrected only by uploading a better CV or editing
  `run-plan.json`; there is no selector.
- A new market is a template file, not a code change.
