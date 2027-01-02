import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCvResponse,
  parseDecisionSearchResponse,
  parseDecisionsResponse,
  parseInterestsResponse,
  parseJobsResponse,
  parseJsonEvent,
  parseLearningResponse,
  parseMarketResponse,
  parseOkResponse,
  parseRegionsResponse,
  parseRemoteAbroadResponse,
  parseRunBatch,
  parseRunCompanies,
  parseRunDone,
  parseRunLog,
  parseRunProgress,
  parseRunStage,
  parseSettingsView,
  parseStateResponse,
  parseSyncResponse,
} from "../src/shared/api-validate.ts";

type Parser = (value: unknown) => unknown;

function rejects(parser: Parser, value: unknown, pattern: RegExp, label: string): void {
  assert.throws(() => parser(value), pattern, label);
}

const market = {
  country: "IL",
  currency: "ILS",
  period: "month",
  regions: ["center"],
  groups: {},
  labels: { center: "Center" },
};

const profile = {
  name: "Jane Doe",
  cvFile: "jane-doe.pdf",
  field: "it",
  alsoFields: [],
  headline: "",
  years: 19,
  managementYears: 9,
  stack: 2,
  domains: 2,
  compFloor: null,
  locations: 1,
  tracks: [{ key: "b", label: "Senior EM" }],
};

const state = {
  configDir: "/config",
  llm: { configured: false, model: null },
  profile,
  profileError: null,
  configError: null,
  market,
  regions: ["center"],
  remoteAbroad: false,
  interests: [],
  stats: { jobs: 1, active: 1, scored: 1, decisions: 0, rejects: 0 },
  rejects: [],
  rejectSamples: [],
  planError: null,
  plan: { field: "Hi-Tech", tracks: [{ key: "b", label: "Senior EM" }], exclusions: [] },
  activeTracks: ["b"],
  trackTerms: [{ key: "b", include: ["manager"] }],
  tracksDebug: { version: 1, tracks: [{ key: "b", includes: 2, enabled: true }] },
  fields: [{ id: "it", label: "Hi-Tech" }],
  boards: 0,
  staleBoards: 0,
  neverCollected: 0,
  failedBoards: 0,
  dueBoards: 0,
  lastCollectionAt: null,
  lastScan: null,
  platforms: 0,
  sources: [{ name: "greenhouse", label: "Greenhouse" }],
  markets: [{ code: "il", label: "Israel", launch: "public" }],
  running: false,
};

const job = {
  id: "job-1",
  source: "greenhouse",
  company: "Example",
  title: "Engineering Manager",
  url: "https://example.com/job",
  locations: ["Tel Aviv"],
  remote: false,
  hybrid: false,
  description: "Lead the team",
  lang: "en",
  country: "IL",
  track: "b",
  score: 82,
  reasons: ["fits"],
  flags: [],
};

const fullSummary = {
  collected: 10,
  inserted: 8,
  evaluated: 8,
  eligible: 5,
  scored: 5,
  matches: 2,
  found: null,
  stored: null,
  added: null,
  matchedRoles: null,
  errors: 0,
  failure: null,
};

const learning = {
  applied: 5,
  skipped: 10,
  enoughLabels: true,
  tracks: [{ track: "b", applied: 5, skipped: 10, appliedMedian: 85, skippedMedian: 50 }],
  suggestedMinScore: 68,
  preferences: [{ term: "remote", applied: 2, skipped: 3, appliedRate: 0.4, baselineRate: 0.3 }],
  constraints: [
    {
      id: "domain:adtech",
      kind: "domain",
      value: "adtech",
      note: "no adtech",
      status: "proposed",
      text: "Down-weight adtech",
    },
  ],
  shadow: {
    n: 10,
    labelled: 4,
    meanDelta: 1.5,
    agreement: 0.6,
    needed: 20,
    solidAt: 50,
    comparison: {
      aucLearned: 0.72,
      aucBaseline: 0.68,
      interval: { low: 0.6, high: 0.8 },
      precision: { k: 5, learned: 0.7, baseline: 0.6 },
    },
  },
};

test("valid response payloads parse and minimal optional fields pass", () => {
  assert.deepEqual(parseStateResponse(state), state);
  assert.deepEqual(
    parseStateResponse({ ...state, profile: null, market: null, plan: null, tracksDebug: null }),
    { ...state, profile: null, market: null, plan: null, tracksDebug: null },
  );
  assert.deepEqual(parseJobsResponse({ jobs: [job], total: 1, postings: 1 }).jobs, [job]);
  assert.deepEqual(parseJobsResponse({ jobs: [{ ...job, comp: { amount: 1, currency: "ILS", period: "month", raw: "1" } }], total: 1, postings: 1 }).jobs.length, 1);
  assert.deepEqual(
    parseDecisionsResponse({
      decisions: [
        { jobId: "a", label: "skipped", company: "Example", title: "Role", at: "2026-01-01" },
      ],
    }).decisions.length,
    1,
  );
  const searchHit = {
    jobId: "a",
    label: "skipped",
    company: "Example",
    title: "Role",
    at: "2026-01-01",
    matches: [
      {
        field: "title",
        segments: [
          { text: "R", matched: true },
          { text: "ole", matched: false },
        ],
      },
      {
        field: "note",
        segments: [
          { text: "…prefer ", matched: false },
          { text: "Java", matched: true },
          { text: "…", matched: false },
        ],
      },
    ],
  };
  assert.deepEqual(parseDecisionSearchResponse({ decisions: [searchHit] }), {
    decisions: [searchHit],
  });
  const longContext = "x".repeat(140);
  const multiContext = {
    ...searchHit,
    matches: [
      searchHit.matches[0],
      { field: "note", segments: [{ text: longContext, matched: true }] },
      { field: "location", segments: [{ text: longContext, matched: true }] },
      { field: "description", segments: [{ text: longContext, matched: true }] },
    ],
  };
  assert.equal(
    parseDecisionSearchResponse({ decisions: [multiContext] }).decisions[0].matches.length,
    4,
  );
  const stripped = parseDecisionSearchResponse({
    decisions: [{ ...searchHit, note: "full secret note", description: "full secret description" }],
  }).decisions[0];
  assert.ok(!("note" in stripped) && !("description" in stripped));
  assert.deepEqual(parseLearningResponse(learning), learning);
  assert.deepEqual(
    parseLearningResponse({ ...learning, shadow: null, tracks: [{ track: "b", applied: 1, skipped: 2 }] }),
    { ...learning, shadow: null, tracks: [{ track: "b", applied: 1, skipped: 2 }] },
  );
  assert.deepEqual(parseSettingsView({ provider: "deepseek", model: "m", hasLlmKey: true }), {
    provider: "deepseek",
    model: "m",
    hasLlmKey: true,
  });
  assert.deepEqual(parseSettingsView({ provider: null, model: null, hasLlmKey: false }), {
    provider: null,
    model: null,
    hasLlmKey: false,
  });
  const cv = {
    profile: {
      name: "Jane",
      headline: "",
      years: 1,
      managementYears: 0,
      domains: [],
      stack: [],
    },
    characters: 10,
  };
  assert.deepEqual(parseCvResponse(cv), cv);
  assert.deepEqual(parseMarketResponse({ market }), { market });
  assert.deepEqual(parseInterestsResponse({ interests: ["ai"] }), { interests: ["ai"] });
  assert.deepEqual(parseRegionsResponse({ regions: ["center"] }), { regions: ["center"] });
  assert.deepEqual(parseRemoteAbroadResponse({ remoteAbroad: true }), { remoteAbroad: true });
  assert.deepEqual(parseOkResponse({ ok: true }), { ok: true });
  assert.deepEqual(parseSyncResponse({ boards: 3 }), { boards: 3 });
  assert.deepEqual(parseSyncResponse({ boards: 0, builtAt: "now", reason: "no index" }), {
    boards: 0,
    builtAt: "now",
    reason: "no index",
  });
  assert.deepEqual(
    parseSyncResponse({ boards: 3, builtAt: "now", updated: true, added: 2 }),
    { boards: 3, builtAt: "now", updated: true, added: 2 },
  );
  assert.deepEqual(
    parseSyncResponse({ boards: 0, reason: "no index", code: "no-index" }),
    { boards: 0, reason: "no index", code: "no-index" },
  );
  assert.deepEqual(parseRunLog({ text: "line" }), { text: "line" });
  assert.deepEqual(
    parseRunProgress({ stage: "collect", unit: "companies", done: 2, total: 4, postings: 7 }),
    { stage: "collect", unit: "companies", done: 2, total: 4, postings: 7 },
  );
  assert.deepEqual(
    parseRunProgress({ stage: "collect", unit: "sources", done: 1, total: 3 }),
    { stage: "collect", unit: "sources", done: 1, total: 3 },
  );
  assert.deepEqual(
    parseRunProgress({ stage: "directory", done: 1, total: 2, found: 3 }),
    { stage: "directory", done: 1, total: 2, found: 3 },
  );
  assert.deepEqual(parseRunProgress({ stage: "score", done: 1, total: 2 }), {
    stage: "score",
    done: 1,
    total: 2,
  });
  assert.deepEqual(parseRunStage({ name: "existing" }), { name: "existing" });
  assert.deepEqual(parseRunBatch({ companies: 1, postings: 2, scored: 3 }), {
    companies: 1,
    postings: 2,
    scored: 3,
  });
  assert.deepEqual(parseRunCompanies({ names: ["Example"] }), { names: ["Example"] });
  assert.deepEqual(parseRunDone({ code: null, summary: null }), { code: null, summary: null });
  assert.deepEqual(parseRunDone({ code: 0, summary: fullSummary }), {
    code: 0,
    summary: fullSummary,
  });
  assert.deepEqual(
    parseRunDone({
      code: 1,
      summary: { ...fullSummary, failed: 0, seconds: 3, sources: 1 },
      error: "failed",
      transcript: "log",
    }),
    {
      code: 1,
      summary: { ...fullSummary, failed: 0, seconds: 3, sources: 1 },
      error: "failed",
      transcript: "log",
    },
  );
  assert.deepEqual(
    parseRunDone({
      code: 0,
      summary: {
        ...fullSummary,
        boardsAttempted: 2,
        boardsSucceeded: 2,
        boardsFailed: 0,
        remainingBoards: 5,
        partial: true,
      },
    }).summary,
    {
      ...fullSummary,
      boardsAttempted: 2,
      boardsSucceeded: 2,
      boardsFailed: 0,
      remainingBoards: 5,
      partial: true,
    },
  );
  assert.deepEqual(parseJsonEvent('{"ok":true}'), { ok: true });
  assert.equal(parseJsonEvent("{bad"), null);
});

test("invalid state, jobs and profile payloads are rejected", () => {
  for (const bad of [null, [], "state", { ...state, profile: { ...profile, name: 5 } }]) {
    rejects(parseStateResponse, bad, /invalid profile response|invalid state response/, "state profile");
  }
  rejects(parseStateResponse, { ...state, stats: { ...state.stats, jobs: "1" } }, /invalid state response/, "state stats");
  rejects(parseStateResponse, { ...state, markets: [{ code: "il", label: "IL", launch: "beta" }] }, /invalid market option response/, "state market option");
  rejects(parseStateResponse, { ...state, markets: undefined }, /invalid state response/, "state missing markets");
  rejects(parseStateResponse, { ...state, staleBoards: "1" }, /invalid state response/, "state staleBoards");
  rejects(parseStateResponse, { ...state, neverCollected: "1" }, /invalid state response/, "state neverCollected");
  rejects(parseStateResponse, { ...state, failedBoards: "1" }, /invalid state response/, "state failedBoards");
  rejects(parseStateResponse, { ...state, dueBoards: "1" }, /invalid state response/, "state dueBoards");
  rejects(parseStateResponse, { ...state, lastCollectionAt: 3 }, /invalid state response/, "state lastCollectionAt");
  rejects(parseStateResponse, { ...state, market: undefined }, /invalid market response/, "state market");
  rejects(parseJobsResponse, { jobs: [job], total: "1", postings: 1 }, /invalid jobs response/, "jobs total");
  rejects(parseJobsResponse, { jobs: [{ ...job, lang: "fr" }], total: 1, postings: 1 }, /invalid jobs response/, "job lang");
  rejects(parseJobsResponse, { jobs: [{ ...job, comp: { period: "week" } }], total: 1, postings: 1 }, /invalid compensation response/, "job comp period");
  rejects(parseJobsResponse, { jobs: [{ ...job, comp: null }], total: 1, postings: 1 }, /invalid compensation response/, "job comp null");
  rejects(parseJobsResponse, { jobs: [{ ...job, postedAt: 5 }], total: 1, postings: 1 }, /invalid jobs response/, "job postedAt");
  rejects(parseJobsResponse, { jobs: [{ ...job, hybrid: "yes" }], total: 1, postings: 1 }, /invalid jobs response/, "job hybrid");
  rejects(parseJobsResponse, { jobs: [{ ...job, hybrid: undefined }], total: 1, postings: 1 }, /invalid jobs response/, "job hybrid missing");
});

test("invalid decisions, learning and settings payloads are rejected", () => {
  rejects(parseDecisionsResponse, { decisions: [{}] }, /invalid decisions response/, "decision shape");
  rejects(
    parseDecisionsResponse,
    { decisions: [{ jobId: "a", label: "hired", company: "E", title: "T", at: "now" }] },
    /invalid decisions response/,
    "decision stage",
  );
  const baseHit = {
    jobId: "a",
    label: "skipped",
    company: "Example",
    title: "Role",
    at: "2026-01-01",
    matches: [
      {
        field: "title",
        segments: [{ text: "Role", matched: true }],
      },
    ],
  };
  rejects(parseDecisionSearchResponse, { decisions: [{}] }, /invalid decisions response/, "search decision shape");
  rejects(parseDecisionSearchResponse, { decisions: [{ ...baseHit, matches: "none" }] }, /invalid decisions response/, "search matches shape");
  rejects(
    parseDecisionSearchResponse,
    { decisions: [{ ...baseHit, matches: [{ field: "other", segments: [{ text: "x", matched: true }] }] }] },
    /invalid decisions response/,
    "search match field",
  );
  rejects(
    parseDecisionSearchResponse,
    { decisions: [{ ...baseHit, matches: [{ field: "title", segments: [{ text: "Role", matched: "yes" }] }] }] },
    /invalid decisions response/,
    "search match flag",
  );
  rejects(
    parseDecisionSearchResponse,
    { decisions: [{ ...baseHit, matches: [{ field: "title", segments: [{ text: "", matched: true }] }] }] },
    /invalid decisions response/,
    "search empty segment",
  );
  rejects(
    parseDecisionSearchResponse,
    { decisions: [{ ...baseHit, matches: [{ field: "title", segments: [{ text: "Role", matched: false }] }] }] },
    /invalid decisions response/,
    "search match without mark",
  );
  rejects(
    parseDecisionSearchResponse,
    {
      decisions: [
        {
          ...baseHit,
          matches: [
            ...baseHit.matches,
            { field: "title", segments: [{ text: "Role", matched: true }] },
          ],
        },
      ],
    },
    /invalid decisions response/,
    "search duplicate field",
  );
  rejects(
    parseDecisionSearchResponse,
    {
      decisions: [
        {
          ...baseHit,
          matches: [{ field: "title", segments: [{ text: "Other", matched: true }] }],
        },
      ],
    },
    /invalid decisions response/,
    "search title mismatch",
  );
  rejects(
    parseDecisionSearchResponse,
    {
      decisions: [
        {
          ...baseHit,
          matches: [
            {
              field: "note",
              segments: [{ text: "x".repeat(201), matched: true }],
            },
          ],
        },
      ],
    },
    /invalid decisions response/,
    "search context bound",
  );
  rejects(
    parseDecisionSearchResponse,
    {
      decisions: [
        {
          ...baseHit,
          matches: [
            { field: "stage", segments: [{ text: "applied", matched: true }] },
          ],
        },
      ],
    },
    /invalid decisions response/,
    "search stage mismatch",
  );
  rejects(parseLearningResponse, { ...learning, tracks: [{ ...learning.tracks[0], appliedMedian: "85" }] }, /invalid learning response/, "track median");
  rejects(parseLearningResponse, { ...learning, preferences: [{ term: "x" }] }, /invalid learning response/, "preference");
  rejects(parseLearningResponse, { ...learning, constraints: [{ ...learning.constraints[0], status: "maybe" }] }, /invalid learning response/, "constraint status");
  rejects(parseLearningResponse, { ...learning, shadow: { ...learning.shadow, comparison: { ...learning.shadow.comparison, interval: { low: 0.1 } } } }, /invalid learning response/, "shadow interval");
  rejects(parseLearningResponse, { ...learning, shadow: { ...learning.shadow, comparison: { ...learning.shadow.comparison, precision: { k: 1 } } } }, /invalid learning response/, "shadow precision");
  rejects(parseLearningResponse, { ...learning, shadow: undefined }, /invalid learning response/, "shadow missing");
  rejects(parseSettingsView, { provider: "other", model: null, hasLlmKey: false }, /invalid settings response/, "settings provider");
  rejects(parseSettingsView, { provider: null, model: 3, hasLlmKey: false }, /invalid settings response/, "settings model");
});

test("invalid mutation and run payloads are rejected", () => {
  rejects(parseCvResponse, { profile: { name: "J" }, characters: 1 }, /invalid CV response/, "cv profile");
  rejects(parseMarketResponse, { market: null }, /invalid market response/, "market response");
  rejects(parseMarketResponse, { market: { ...market, labels: { center: 2 } } }, /invalid market response/, "market labels");
  rejects(parseInterestsResponse, { interests: [1] }, /invalid interests response/, "interests");
  rejects(parseRegionsResponse, { regions: "center" }, /invalid regions response/, "regions");
  rejects(parseRemoteAbroadResponse, { remoteAbroad: "yes" }, /invalid remote-abroad response/, "remoteAbroad");
  rejects(parseOkResponse, { ok: false }, /invalid operation response/, "ok false");
  rejects(parseSyncResponse, { boards: "3" }, /invalid company sync response/, "sync boards");
  rejects(parseSyncResponse, { boards: 1, reason: 2 }, /invalid company sync response/, "sync reason");
  rejects(parseSyncResponse, { boards: 1, updated: "yes" }, /invalid company sync response/, "sync updated");
  rejects(parseSyncResponse, { boards: 1, added: "2" }, /invalid company sync response/, "sync added");
  rejects(parseSyncResponse, { boards: 1, code: "other" }, /invalid company sync response/, "sync code");
  rejects(parseRunLog, { text: 1 }, /invalid run log response/, "run log");
  rejects(parseRunProgress, { stage: "other", done: 1, total: 2 }, /invalid run progress response/, "progress stage");
  rejects(parseRunProgress, { stage: "collect", done: 1 }, /invalid run progress response/, "progress total");
  rejects(parseRunProgress, { stage: "collect", done: 1, total: 2, found: "3" }, /invalid run progress response/, "progress found");
  rejects(parseRunProgress, { stage: "collect", done: 1, total: 2, unit: "boards" }, /invalid run progress response/, "progress unit");
  rejects(parseRunProgress, { stage: "collect", done: 1, total: 2 }, /invalid run progress response/, "collect missing unit");
  rejects(parseRunProgress, { stage: "directory", unit: "companies", done: 1, total: 2 }, /invalid run progress response/, "directory with unit");
  rejects(parseRunProgress, { stage: "score", unit: "sources", done: 1, total: 2 }, /invalid run progress response/, "score with unit");
  rejects(parseRunProgress, { stage: "directory", done: 1, total: 2, postings: 4 }, /invalid run progress response/, "directory with postings");
  rejects(parseRunStage, { name: "" }, /invalid run stage response/, "stage name");
  rejects(parseRunBatch, { companies: 1, postings: 2 }, /invalid run batch response/, "batch");
  rejects(parseRunCompanies, { names: ["A", 2] }, /invalid run companies response/, "companies");
  rejects(parseRunDone, { code: "0" }, /invalid run result response/, "done code");
  rejects(parseRunDone, { code: 0, summary: { ...fullSummary, failure: "bad" } }, /invalid run summary response/, "done failure");
  rejects(parseRunDone, { code: 0, summary: { ...fullSummary, collected: undefined } }, /invalid run summary response/, "done required count");
  rejects(parseRunDone, { code: 0, summary: { ...fullSummary, seconds: "3" } }, /invalid run summary response/, "done optional count");
  rejects(parseRunDone, { code: 0, summary: { ...fullSummary, boardsAttempted: "2" } }, /invalid run summary response/, "done boards count");
  rejects(parseRunDone, { code: 0, summary: { ...fullSummary, partial: "yes" } }, /invalid run summary response/, "done partial");
});
