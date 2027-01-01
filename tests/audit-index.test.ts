import { test } from "node:test";
import assert from "node:assert/strict";
import {
  auditCatalog,
  auditCompanyIndex,
  auditRuntimeBoards,
  auditSourceFunnel,
  formatAuditSummary,
  loadAuditIndex,
  parseAuditArgs,
} from "../scripts/audit-index.ts";
import {
  markBoardClassified,
  openCatalog,
  recordCatalogBoards,
  recordCatalogRun,
  saveCompanySegments,
  setCatalogMeta,
  setSweepState,
} from "../src/engine/aggregation/catalog.ts";
import { open, saveScores, upsertBoards, upsertJobs } from "../src/storage/db.ts";

const at = "2026-12-25T00:00:00.000Z";

test("audit summarizes boards, roles, segments, companies and duplicates", () => {
  const report = auditCompanyIndex(
    {
      version: 2,
      builtAt: "2026-12-25T00:00:00.000Z",
      market: "IL",
      boards: [
        {
          ats: "lever",
          ident: "a",
          name: "Acme",
          companyId: "il:acme",
          segments: ["tech", "finance"],
          roles: 3,
        },
        {
          ats: "ashby",
          ident: "b",
          name: "Acme",
          companyId: "il:other",
          segments: ["tech"],
        },
        {
          ats: "greenhouse",
          ident: "c",
          name: "Beta",
          companyId: "il:acme",
        },
      ],
    },
    Date.parse("2026-12-25T02:00:00.000Z"),
  );

  assert.equal(report.ageHours, 2);
  assert.equal(report.boards, 3);
  assert.equal(report.totalRoles, 3);
  assert.equal(report.withRoles, 1);
  assert.equal(report.withoutRoles, 2);
  assert.equal(report.segmented, 2);
  assert.equal(report.unsegmented, 1);
  assert.deepEqual(report.byAts.lever, {
    boards: 1,
    roles: 3,
    withRoles: 1,
    withoutRoles: 0,
    segmented: 1,
    unsegmented: 0,
  });
  assert.deepEqual(report.segments, { finance: 1, tech: 2 });
  assert.equal(report.companies.distinct, 2);
  assert.equal(report.companies.multiBoard, 1);
  assert.deepEqual(report.companies.duplicateNameGroups, [
    { name: "acme", companyIds: ["il:acme", "il:other"] },
  ]);
});

test("audit catalog distinguishes segmented, explicit empty and pending boards", () => {
  const db = openCatalog(":memory:");
  recordCatalogBoards(
    db,
    "IL",
    [
      { ats: "ashby", ident: "a", name: "Acme", openRoles: 3 },
      { ats: "greenhouse", ident: "b", name: "Beta", openRoles: 0 },
      { ats: "lever", ident: "c", name: "Gamma", openRoles: 2 },
    ],
    at,
  );
  recordCatalogBoards(db, "US", [{ ats: "lever", ident: "usco", name: "US Co", openRoles: 1 }], at);
  saveCompanySegments(db, "il:acme", ["tech"], "llm", null, at);
  markBoardClassified(db, "greenhouse", "b", "llm", at);
  setCatalogMeta(db, "ica_backfill_completed_at", at);
  setSweepState(db, "IL", "ica_companies", 0, at);
  recordCatalogRun(db, "IL", { boards: 3, classified: 2, sweep: { names: 4, hits: 1 } }, at);
  // Older market catalogs predate the text key cursor table.
  db.exec("DROP TABLE sweep_text_state");

  const audit = auditCatalog(db, "IL");
  assert.equal(audit.boards.total, 3);
  assert.equal(audit.boards.active, 3);
  assert.equal(audit.boards.segmented, 1);
  assert.equal(audit.boards.explicitEmpty, 1);
  assert.equal(audit.boards.pending, 1);
  assert.equal(audit.boards.emptyRoles, 1);
  assert.equal(audit.byAts.greenhouse?.explicitEmpty, 1);
  assert.equal(audit.byAts.lever?.pending, 1);
  assert.deepEqual(audit.companies, { total: 3, withSegments: 1, withoutSegments: 2 });
  assert.equal(audit.classification.cacheRows, 1);
  assert.deepEqual(audit.classification.bySource, { llm: 1 });
  assert.equal(audit.metadata.ica_backfill_completed_at, at);
  assert.deepEqual(audit.sweep, [{ source: "ica_companies", cursor: 0, updatedAt: at }]);
  assert.deepEqual(audit.lastRuns[0]?.summary, { boards: 3, classified: 2, sweep: { names: 4, hits: 1 } });
});

test("audit runtime boards identifies retired, always-empty and last-14 empty boards", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "lever", ident: "dead", name: "Dead" },
    { ats: "greenhouse", ident: "trailing", name: "Trailing" },
    { ats: "ashby", ident: "healthy", name: "Healthy" },
    { ats: "smartrecruiters", ident: "never", name: "Never Fetched" },
  ]);
  db.prepare("UPDATE boards SET enabled = 0 WHERE ident = 'dead'").run();
  const insert = db.prepare(
    "INSERT INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES (?, ?, ?, ?, 0, 0)",
  );
  for (let i = 0; i < 20; i++) {
    const when = new Date(Date.UTC(2026, 11, 5, 0, i)).toISOString();
    insert.run("lever", "dead", when, 0);
  }
  for (let i = 0; i < 14; i++) {
    const when = new Date(Date.UTC(2026, 11, 11, 0, i)).toISOString();
    insert.run("greenhouse", "trailing", when, 0);
    insert.run("ashby", "healthy", when, i === 0 ? 5 : 0);
  }

  const audit = auditRuntimeBoards(db);
  assert.equal(audit.boards, 4);
  assert.equal(audit.enabled, 3);
  assert.equal(audit.disabled, 1);
  assert.equal(audit.yield?.boardsWithHistory, 3);
  assert.equal(audit.yield?.boardsWithoutHistory, 1);
  assert.deepEqual(audit.yield?.alwaysEmpty, [
    { board: "lever:dead", name: "Dead", runs: 20 },
    { board: "greenhouse:trailing", name: "Trailing", runs: 14 },
  ]);
  // Healthy has an older non-zero fetch among its last 14 runs.
  assert.deepEqual(audit.yield?.last14Empty, [
    { board: "greenhouse:trailing", name: "Trailing", runs: 14, enabled: true },
    { board: "lever:dead", name: "Dead", runs: 20, enabled: false },
  ]);
  assert.deepEqual(audit.yield?.retired, [{ board: "lever:dead", name: "Dead", runs: 20 }]);
});

test("audit CLI parses bounds and validates market or arguments", () => {
  assert.deepEqual(
    parseAuditArgs(
      [
        "--market",
        "il",
        "--base-url=https://example.test/",
        "--report-dir",
        "out/custom",
        "--catalog=state.sqlite",
        "--runtime-db",
        "jobs.db",
      ],
      {},
    ),
    {
      market: "IL",
      baseUrl: "https://example.test",
      reportDir: "out/custom",
      minScore: 65,
      verifySeeds: false,
      strictSeeds: false,
      catalog: "state.sqlite",
      runtimeDb: "jobs.db",
    },
  );
  const flags = parseAuditArgs(
    ["--min-score", "70", "--verify-seeds", "--strict-seeds", "--seed-ats", "comeet,workday"],
    { MIN_SCORE: "60" },
  );
  assert.equal(flags.minScore, 70);
  assert.equal(flags.verifySeeds, true);
  assert.equal(flags.strictSeeds, true);
  assert.deepEqual(flags.seedAts, ["comeet", "workday"]);
  assert.equal(parseAuditArgs([], { MIN_SCORE: "72" }).minScore, 72);
  assert.throws(() => parseAuditArgs(["--min-score", "-1"], {}), /non-negative/);
  assert.throws(() => parseAuditArgs(["--seed-ats", "unknown"], {}), /known ATS/);
  assert.throws(() => parseAuditArgs(["--market", "ISR"], {}), /two-letter/);
  assert.throws(() => parseAuditArgs(["--unknown"], {}), /unknown argument/);
});

test("audit refuses to label an index for another market", async () => {
  const index = {
    version: 2,
    builtAt: "2026-12-25T00:00:00.000Z",
    market: "US",
    boards: [{ ats: "lever", ident: "a", name: "Acme" }],
  };
  await assert.rejects(
    loadAuditIndex(JSON.stringify(index), "stub", "IL"),
    /index is for US/,
  );
  const loaded = await loadAuditIndex(JSON.stringify(index), "stub", "US");
  assert.equal(loaded.signatureVerified, false);
  assert.equal(loaded.index.market, "US");
});

test("audit summary prints the key counts", () => {
  const report = {
    generatedAt: at,
    market: "IL",
    signatureVerified: false,
    index: auditCompanyIndex({
      version: 2,
      builtAt: at,
      market: "IL",
      boards: [{ ats: "lever", ident: "a", name: "Acme", roles: 2, segments: ["tech"] }],
    }),
  };
  const text = formatAuditSummary(report);
  assert.match(text, /IL index: 1 board\(s\) · 2 role\(s\)/);
  assert.match(text, /platforms: lever 1/);
  assert.match(text, /1 labeled · 0 unlabeled/);
});

test("audit funnel reports jobs, scored and matches by source", () => {
  const db = open(":memory:");
  const base = {
    company: "Acme",
    title: "Engineering Manager",
    url: "https://example.com/1",
    locations: ["Tel Aviv"],
    remote: false,
    hybrid: false,
    description: "A description long enough for a posting.",
    lang: "en" as const,
    country: "IL",
  };
  upsertJobs(db, [
    { ...base, id: "j1", source: "greenhouse" },
    { ...base, id: "j2", source: "greenhouse" },
    { ...base, id: "j3", source: "lever" },
  ]);
  saveScores(
    db,
    [
      { jobId: "j1", track: "b", score: 80, reasons: [], flags: [] },
      { jobId: "j2", track: "b", score: 50, reasons: [], flags: [] },
    ],
    "m",
    "h",
  );
  const funnel = auditSourceFunnel(db, 65);
  assert.equal(funnel.threshold, 65);
  assert.deepEqual(funnel.bySource, {
    greenhouse: { jobs: 2, active: 2, scored: 2, matched: 1 },
    lever: { jobs: 1, active: 1, scored: 0, matched: 0 },
  });
});
