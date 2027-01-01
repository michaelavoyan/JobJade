import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  activeJobCandidates,
  getJob,
  open,
  upsertJobs,
  unscoredJobs,
  deactivateMissing,
  recordBoardSync,
  recordFeedSync,
  getFeedSync,
  recordRejects,
  markEvaluated,
  saveScores,
  clearScores,
  dropScores,
  rejectSummary,
  replaceRejects,
  listBoards,
  mergeIndexBoards,
  upsertBoards,
  funnelCounts,
  topScored,
  countScored,
  recordDecision,
  stats,
} from "../src/storage/db.ts";
import { recordBoardMiss } from "../src/engine/boards.ts";
import {
  collectionFreshness,
  dueFeedSources,
  listBoardsForCollection,
} from "../src/engine/collection-policy.ts";
import { markScorePending } from "../src/engine/run/score-pending.ts";
import { clearDecision } from "../src/engine/decisions.ts";
import type { Job } from "../src/engine/types.ts";

function makeJob(over: Partial<Job> = {}): Job {
  return {
    id: "job1",
    source: "test",
    company: "Acme",
    title: "Engineering Manager",
    url: "https://example.com/1",
    locations: ["Tel Aviv"],
    remote: false,
    hybrid: false,
    description: "A description long enough to be hashed and compared across runs.",
    lang: "en",
    country: "IL",
    ...over,
  };
}

test("upsert is idempotent", () => {
  const db = open(":memory:");
  const first = upsertJobs(db, [makeJob()]);
  assert.equal(first.inserted, 1);

  const second = upsertJobs(db, [makeJob()]);
  assert.equal(second.inserted, 0);
  assert.equal(second.updated, 1);
  assert.equal(second.rescored, 0);
});

test("changed description drops existing scores so the job is re-scored", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob()]);
  saveScores(db, [{ jobId: "job1", track: "b_senior_em", score: 70, reasons: [], flags: [] }], "m", "h");
  markEvaluated(db, ["job1"]);
  assert.equal(unscoredJobs(db, 10).length, 0);

  upsertJobs(db, [makeJob({ description: "Completely different text, now with new requirements." })]);
  assert.equal(unscoredJobs(db, 10).length, 1);
});

test("an evaluated job is not queued again, scored or not", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob()]);
  recordRejects(db, [{ jobId: "job1", track: "b_senior_em", reason: "title_not_in_track" }]);
  markEvaluated(db, ["job1"]);
  assert.equal(unscoredJobs(db, 10).length, 0);
});

test("a job that failed to score stays queued until it is marked evaluated", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob()]);
  recordRejects(db, [{ jobId: "job1", track: "a_director", reason: "title_not_in_track" }]);
  // Rejected on one track but never scored: still pending.
  assert.equal(unscoredJobs(db, 10).length, 1);
  markEvaluated(db, ["job1"]);
  assert.equal(unscoredJobs(db, 10).length, 0);
});

test("deactivateMissing only touches the given source", () => {
  const db = open(":memory:");
  upsertJobs(db, [
    makeJob({ id: "a", source: "greenhouse" }),
    makeJob({ id: "b", source: "greenhouse" }),
    makeJob({ id: "c", source: "lever" }),
  ]);
  const n = deactivateMissing(db, "greenhouse", ["a"]);
  assert.equal(n, 1);
  const rows = db.prepare("SELECT id, active FROM jobs ORDER BY id").all() as Record<string, unknown>[];
  assert.equal(rows.find((r) => r.id === "b")!.active, 0);
  assert.equal(rows.find((r) => r.id === "c")!.active, 1);
});

test("topScored respects threshold and excludes decided jobs", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob({ id: "job1" }), makeJob({ id: "job2" })]);
  saveScores(
    db,
    [
      { jobId: "job1", track: "b_senior_em", score: 80, reasons: ["fits"], flags: [] },
      { jobId: "job2", track: "b_senior_em", score: 40, reasons: [], flags: [] },
    ],
    "m",
    "h",
  );

  assert.equal(topScored(db, { minScore: 65, limit: 10 }).length, 1);
  recordDecision(db, "job1", "skipped");
  assert.equal(topScored(db, { minScore: 65, limit: 10 }).length, 0);
});

test("a posting scored in two tracks appears once, under its best score", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob({ id: "job1" })]);
  saveScores(
    db,
    [
      { jobId: "job1", track: "b_senior_em", score: 70, reasons: ["first"], flags: [] },
      { jobId: "job1", track: "b_em", score: 90, reasons: ["best"], flags: [] },
    ],
    "m",
    "h",
  );

  const rows = topScored(db, { minScore: 0, limit: 10 });
  assert.equal(rows.length, 1, "one posting, one card");
  assert.equal(rows[0].score, 90, "the best track is the one shown");
  assert.equal(rows[0].track, "b_em");
  assert.equal(countScored(db, 0), 1, "the count is postings, not score rows");
});

test("recordDecision advances a stage in place", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob()]);
  recordDecision(db, "job1", "applied");
  recordDecision(db, "job1", "interview");
  const rows = db.prepare("SELECT label, updated_at FROM decisions").all() as Record<string, unknown>[];
  assert.equal(rows.length, 1, "advancing must not create a second row");
  assert.equal(rows[0].label, "interview");
  assert.ok(rows[0].updated_at);
});

test("a decision can be cleared so the posting returns", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob({ id: "job1" })]);
  saveScores(db, [{ jobId: "job1", track: "b_senior_em", score: 80, reasons: [], flags: [] }], "m", "h");
  recordDecision(db, "job1", "skipped");
  assert.equal(topScored(db, { minScore: 0, limit: 10 }).length, 0, "a decided posting is hidden");

  assert.equal(clearDecision(db, "job1"), true);
  assert.equal(topScored(db, { minScore: 0, limit: 10 }).length, 1, "clearing the decision brings it back");
  assert.equal(clearDecision(db, "job1"), false, "clearing twice is a no-op");
});

test("funnelCounts returns stages in pipeline order", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob({ id: "a" }), makeJob({ id: "b" }), makeJob({ id: "c" })]);
  recordDecision(db, "a", "interview");
  recordDecision(db, "b", "applied");
  recordDecision(db, "c", "skipped");
  const counts = funnelCounts(db);
  assert.deepEqual(
    counts.map((c) => c.stage),
    ["applied", "interview", "skipped"],
  );
});

test("discovered boards are remembered and deduplicated", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 12 },
    { ats: "lever", ident: "other", name: "Other", openRoles: 3 },
  ]);
  assert.equal(listBoards(db).length, 2);

  upsertBoards(db, [{ ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 20 }]);
  const boards = listBoards(db);
  assert.equal(boards.length, 2, "a known board is updated, not duplicated");
  assert.equal(boards.find((b) => b.ident === "acme")!.openRoles, 20);
});

test("re-upserting a Comeet board keeps its token when none is supplied", () => {
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "comeet", ident: "72.006", token: "abc", name: "Acme" }]);
  upsertBoards(db, [{ ats: "comeet", ident: "72.006", name: "Acme", openRoles: 12 }]);
  const [board] = listBoards(db);
  assert.equal(board.token, "abc", "the token must not be lost");
  assert.equal(board.openRoles, 12);
});

test("boards keep the segments imported from the signed index", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "lever", ident: "acme", name: "Acme", segments: ["tech", "finance"] },
  ]);
  assert.deepEqual(listBoards(db)[0].segments, ["finance", "tech"]);

  upsertBoards(db, [{ ats: "lever", ident: "acme", name: "Acme", openRoles: 5 }]);
  assert.deepEqual(
    listBoards(db)[0].segments,
    ["finance", "tech"],
    "a later upsert without labels does not erase them",
  );

  upsertBoards(db, [
    { ats: "lever", ident: "acme", name: "Acme", segments: ["retail"] },
  ]);
  assert.deepEqual(listBoards(db)[0].segments, ["retail"]);
});

test("a board that keeps failing is retired", () => {
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "lever", ident: "gone", name: "Gone" }]);
  for (let i = 0; i < 13; i++) recordBoardMiss(db, "lever", "gone");
  assert.equal(listBoards(db).length, 1, "still active before the limit");

  recordBoardMiss(db, "lever", "gone");
  assert.equal(listBoards(db).length, 0, "retired after the limit");
  assert.equal(listBoards(db, false).length, 1, "but still on record");
});

test("re-discovering a retired board revives it", () => {
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "lever", ident: "back", name: "Back" }]);
  for (let i = 0; i < 14; i++) recordBoardMiss(db, "lever", "back");
  assert.equal(listBoards(db).length, 0);

  upsertBoards(db, [{ ats: "lever", ident: "back", name: "Back", openRoles: 5 }]);
  assert.equal(listBoards(db).length, 1);
});

test("dropScores removes a stale verdict for one track only", () => {  const db = open(":memory:");
  upsertJobs(db, [makeJob()]);
  saveScores(
    db,
    [
      { jobId: "job1", track: "b_senior_em", score: 80, reasons: [], flags: [] },
      { jobId: "job1", track: "a_director", score: 50, reasons: [], flags: [] },
    ],
    "m",
    "h",
  );
  dropScores(db, [{ jobId: "job1", track: "a_director" }]);
  const rows = topScored(db, { minScore: 0, limit: 10 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].track, "b_senior_em");
});

test("topScored returns reasons and locations parsed from JSON", () => {  const db = open(":memory:");
  upsertJobs(db, [makeJob({ id: "job1", locations: ["Tel Aviv", "Herzliya"] })]);
  saveScores(db, [{ jobId: "job1", track: "b_senior_em", score: 90, reasons: ["a", "b"], flags: ["remote"] }], "m", "h");
  const [row] = topScored(db, { minScore: 65, limit: 10 });
  assert.deepEqual(row.locations, ["Tel Aviv", "Herzliya"]);
  assert.deepEqual(row.reasons, ["a", "b"]);
  assert.deepEqual(row.flags, ["remote"]);
});

test("activeJobCandidates keeps the stored hybrid flag", () => {
  const db = open(":memory:");
  upsertJobs(db, [
    makeJob({ id: "hybrid", hybrid: true }),
    makeJob({ id: "onsite" }),
  ]);
  const candidates = new Map(activeJobCandidates(db, 10).map((job) => [job.id, job]));
  assert.equal(candidates.get("hybrid")?.hybrid, true);
  assert.equal(candidates.get("onsite")?.hybrid, false);
});

test("changing only the work mode rewrites the row and content hash", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob({ id: "old", remote: true })]);
  const before = getJob(db, "old");
  const hashOf = () =>
    (db.prepare("SELECT content_hash FROM job_hashes WHERE job_id = 'old'").get() as {
      content_hash: string;
    }).content_hash;
  const beforeHash = hashOf();
  assert.equal(before?.remote, true);
  assert.equal(before?.hybrid, false);
  upsertJobs(db, [makeJob({ id: "old", remote: false, hybrid: true })]);
  const after = getJob(db, "old");
  assert.equal(after?.remote, false);
  assert.equal(after?.hybrid, true);
  assert.notEqual(hashOf(), beforeHash);
});

test("topScored and countScored filter hybrid and combine work modes as a union", () => {
  const db = open(":memory:");
  upsertJobs(db, [
    makeJob({ id: "remote", remote: true }),
    makeJob({ id: "hybrid", hybrid: true }),
    makeJob({ id: "both", remote: true, hybrid: true }),
    makeJob({ id: "onsite" }),
  ]);
  saveScores(
    db,
    [
      { jobId: "remote", track: "t", score: 90, reasons: [], flags: [] },
      { jobId: "hybrid", track: "t", score: 80, reasons: [], flags: [] },
      { jobId: "both", track: "t", score: 70, reasons: [], flags: [] },
      { jobId: "onsite", track: "t", score: 60, reasons: [], flags: [] },
    ],
    "m",
    "h",
  );

  assert.deepEqual(
    topScored(db, { minScore: 1, limit: 10, hybrid: true }).map((j) => j.id),
    ["hybrid", "both"],
  );
  assert.equal(countScored(db, 1, { hybrid: true }), 2);
  assert.deepEqual(
    topScored(db, { minScore: 1, limit: 10, remote: true, hybrid: true }).map((j) => j.id),
    ["remote", "hybrid", "both"],
  );
  assert.equal(countScored(db, 1, { remote: true, hybrid: true }), 3);
  assert.equal(countScored(db, 1), 4);
  assert.equal(
    topScored(db, { minScore: 1, limit: 10 }).find((j) => j.id === "hybrid")?.hybrid,
    true,
    "stored hybrid status returns on read",
  );
});

test("topScored filters remote roles", () => {
  const db = open(":memory:");
  upsertJobs(db, [
    makeJob({ id: "a", remote: true, postedAt: "2026-12-01" }),
    makeJob({ id: "b", remote: false, postedAt: "2026-12-03" }),
    makeJob({ id: "c", remote: true, postedAt: "2026-12-02" }),
  ]);
  saveScores(
    db,
    [
      { jobId: "a", track: "t", score: 60, reasons: [], flags: [] },
      { jobId: "b", track: "t", score: 90, reasons: [], flags: [] },
      { jobId: "c", track: "t", score: 70, reasons: [], flags: [] },
    ],
    "m",
    "h",
  );

  assert.deepEqual(
    topScored(db, { minScore: 1, limit: 10, remote: true }).map((j) => j.id),
    ["c", "a"],
  );
  assert.equal(countScored(db, 1, { remote: true }), 2, "the count honours the remote filter");
});

test("topScored and countScored apply an eligibility predicate before the limit", () => {
  const db = open(":memory:");
  upsertJobs(db, [
    makeJob({ id: "a", locations: ["Tel Aviv"] }),
    makeJob({ id: "b", locations: ["London"] }),
    makeJob({ id: "c", locations: ["Paris"] }),
  ]);
  saveScores(
    db,
    [
      { jobId: "a", track: "t", score: 80, reasons: [], flags: [] },
      { jobId: "b", track: "t", score: 90, reasons: [], flags: [] },
      { jobId: "c", track: "t", score: 70, reasons: [], flags: [] },
    ],
    "m",
    "h",
  );
  const eligible = (job: Job) => job.id === "a";
  assert.deepEqual(
    topScored(db, { minScore: 1, limit: 1, eligible }).map((job) => job.id),
    ["a"],
  );
  assert.equal(countScored(db, 1, { eligible }), 1);
});

test("reject recording keeps all counts but only bounded sample rows", () => {
  const db = open(":memory:");
  upsertJobs(db, [
    makeJob({ id: "keep-title", title: "Platform Manager" }),
    ...Array.from({ length: 250 }, (_, i) =>
      makeJob({ id: `r${i}`, title: i === 249 ? "Engineering Director" : `Sales ${i}` }),
    ),
  ]);
  const rejects = Array.from({ length: 250 }, (_, i) => ({
    jobId: i === 0 ? "keep-title" : `r${i - 1}`,
    track: "b_senior_em",
    reason: "title_not_in_track",
    title: i === 0 ? "Platform Manager" : i === 250 ? "Engineering Director" : `Sales ${i - 1}`,
  }));
  // Include the manager title late in the list: samples prioritise it.
  rejects[249] = {
    jobId: "r248",
    track: "b_senior_em",
    reason: "title_not_in_track",
    title: "Engineering Director",
  };
  recordRejects(db, rejects);
  assert.deepEqual(rejectSummary(db, 5), [{ reason: "title_not_in_track", n: 250 }]);
  const rows = db.prepare("SELECT COUNT(*) AS n FROM rejects").get() as { n: number };
  assert.equal(Number(rows.n), 200, "only a bounded sample is stored");
  const manager = db
    .prepare(
      "SELECT COUNT(*) AS n FROM rejects WHERE job_id IN ('keep-title', 'r248')",
    )
    .get() as { n: number };
  assert.equal(Number(manager.n), 2, "manager-like titles are kept in the sample");
});

test("reject summary falls back to legacy rows when no stats exist", () => {
  const db = open(":memory:");
  db.prepare(
    "INSERT INTO rejects (job_id, track, reason, at) VALUES (?, ?, ?, ?)",
  ).run("legacy", "b_senior_em", "outside-region", "2026-12-23T00:00:00.000Z");
  assert.deepEqual(rejectSummary(db, 5), [{ reason: "outside-region", n: 1 }]);
});

test("marking more than a few hundred postings evaluated uses chunked updates", () => {
  const db = open(":memory:");
  const jobs = Array.from({ length: 450 }, (_, i) => makeJob({ id: `j${i}` }));
  upsertJobs(db, jobs);
  markEvaluated(db, jobs.map((job) => job.id));
  assert.equal(unscoredJobs(db, 1_000).length, 0);
});

test("upsert reports newly inserted and changed postings for incremental scoring", () => {
  const db = open(":memory:");
  const changed: string[] = [];
  upsertJobs(db, [makeJob({ id: "a" })], (id, kind) => changed.push(`${kind}:${id}`));
  upsertJobs(db, [makeJob({ id: "a" })], (id, kind) => changed.push(`${kind}:${id}`));
  upsertJobs(db, [makeJob({ id: "a", description: "New description text for the same posting." })], (id, kind) => changed.push(`${kind}:${id}`));
  assert.deepEqual(changed, ["insert:a", "rescore:a"]);
});

test("replaceRejects stores exact counts and only management title samples", () => {
  const db = open(":memory:");
  const rejects = [
    { jobId: "m1", track: "b", reason: "excluded-title", title: "Engineering Manager" },
    ...Array.from({ length: 20 }, (_, i) => ({
      jobId: `r${i}`,
      track: "b",
      reason: "other-country",
      title: `Accountant ${i}`,
    })),
  ];
  replaceRejects(db, rejects);
  assert.deepEqual(rejectSummary(db, 5), [
    { reason: "other-country", n: 20 },
    { reason: "excluded-title", n: 1 },
  ]);
  const rows = db.prepare("SELECT job_id FROM rejects").all() as { job_id: string }[];
  assert.deepEqual(rows.map((r) => r.job_id), ["m1"]);
  replaceRejects(db, [
    { jobId: "m2", track: "b", reason: "duplicate", title: "Sales Director" },
  ]);
  assert.deepEqual(rejectSummary(db, 5), [{ reason: "duplicate", n: 1 }]);
});

test("an unchanged upsert skips rewriting the row and its triggers", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob({ id: "same" })]);
  db.prepare("UPDATE jobs SET last_seen = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", "same");
  const again = upsertJobs(db, [makeJob({ id: "same" })]);
  assert.equal(again.updated, 1);
  assert.equal(again.rescored, 0);
  const row = db.prepare("SELECT last_seen FROM jobs WHERE id = 'same'").get() as { last_seen: string };
  assert.equal(row.last_seen, "2020-01-01T00:00:00.000Z", "unchanged row was not rewritten");

  const changedResult = upsertJobs(db, [
    makeJob({ id: "same", description: "A materially different posting description with new requirements." }),
  ]);
  assert.equal(changedResult.rescored, 1);
  const changed = db.prepare("SELECT last_seen FROM jobs WHERE id = 'same'").get() as {
    last_seen: string;
  };
  assert.notEqual(changed.last_seen, "2020-01-01T00:00:00.000Z", "changed row is written");
});

test("the jobs table has a source/active index for per-source ownership checks", () => {
  const db = open(":memory:");
  const index = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'jobs_source_active'")
    .get() as { name?: string } | undefined;
  assert.equal(index?.name, "jobs_source_active");
});

test("first upsert backfills legacy job hashes without rewriting rows on open", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-content-hash-"));
  const path = join(dir, "jobs.db");
  const description = "A description long enough to be hashed and compared across runs.";
  const descriptionHash = createHash("sha1").update(description).digest("hex").slice(0, 24);
  const ts = "2026-12-24T00:00:00.000Z";
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(`
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        company TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        locations TEXT NOT NULL,
        remote INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL,
        description_hash TEXT NOT NULL,
        posted_at TEXT,
        comp TEXT,
        lang TEXT NOT NULL DEFAULT 'und',
        country TEXT NOT NULL DEFAULT '',
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        evaluated INTEGER NOT NULL DEFAULT 0
      )
    `);
    legacy
      .prepare(
        `INSERT INTO jobs (id, source, company, title, url, locations, remote, description,
                           description_hash, posted_at, comp, lang, country, first_seen, last_seen, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "legacy",
        "test",
        "Acme",
        "Engineering Manager",
        "https://example.com/1",
        JSON.stringify(["Tel Aviv"]),
        0,
        description,
        descriptionHash,
        null,
        null,
        "en",
        "IL",
        ts,
        ts,
        1,
      );
  } finally {
    legacy.close();
  }

  const db = open(path);
  try {
    const columns = db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[];
    assert.ok(columns.some((column) => column.name === "hybrid"), "hybrid column migrates in");
    const before = db.prepare("SELECT COUNT(*) AS n FROM job_hashes").get() as { n: number };
    assert.equal(Number(before.n), 0, "opening does not backfill or rewrite job rows");
    db.prepare("UPDATE jobs SET last_seen = ? WHERE id = 'legacy'").run(ts);
    const result = upsertJobs(db, [makeJob({ id: "legacy" })]);
    assert.equal(result.inserted, 0);
    assert.equal(result.updated, 1);
    const hashRow = db
      .prepare("SELECT content_hash FROM job_hashes WHERE job_id = 'legacy'")
      .get() as { content_hash: string } | undefined;
    assert.ok(hashRow && hashRow.content_hash.length > 0, "legacy hash is seeded on first upsert");
    const after = db.prepare("SELECT last_seen FROM jobs WHERE id = 'legacy'").get() as {
      last_seen: string;
    };
    assert.equal(after.last_seen, ts, "unchanged legacy row is not rewritten");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test("migrating the hybrid column rehashes existing rows so non-hybrid jobs stay untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-hybrid-migration-"));
  const path = join(dir, "jobs.db");
  const description = "A description long enough to be hashed and compared across runs.";
  const descriptionHash = createHash("sha1").update(description).digest("hex").slice(0, 24);
  const ts = "2026-12-24T00:00:00.000Z";
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(`
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        company TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        locations TEXT NOT NULL,
        remote INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL,
        description_hash TEXT NOT NULL,
        posted_at TEXT,
        comp TEXT,
        lang TEXT NOT NULL DEFAULT 'und',
        country TEXT NOT NULL DEFAULT '',
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        evaluated INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE job_hashes (
        job_id TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL
      );
    `);
    const insertLegacy = legacy.prepare(
      `INSERT INTO jobs (id, source, company, title, url, locations, remote, description,
                         description_hash, posted_at, comp, lang, country, first_seen, last_seen, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertLegacy.run(
      "legacy",
      "test",
      "Acme",
      "Engineering Manager",
      "https://example.com/1",
      JSON.stringify(["Tel Aviv"]),
      0,
      description,
      descriptionHash,
      null,
      null,
      "en",
      "IL",
      ts,
      ts,
      1,
    );
    insertLegacy.run(
      "old-hybrid",
      "test",
      "Acme",
      "Engineering Manager",
      "https://example.com/2",
      JSON.stringify(["Tel Aviv"]),
      1,
      description,
      descriptionHash,
      null,
      null,
      "en",
      "IL",
      ts,
      ts,
      1,
    );
    legacy.prepare("INSERT INTO job_hashes (job_id, content_hash) VALUES (?, ?)").run(
      "legacy",
      "pre-hybrid-hash",
    );
    legacy.prepare("INSERT INTO job_hashes (job_id, content_hash) VALUES (?, ?)").run(
      "old-hybrid",
      "pre-hybrid-hash",
    );
  } finally {
    legacy.close();
  }

  const db = open(path);
  try {
    const migrated = db
      .prepare("SELECT content_hash FROM job_hashes WHERE job_id = 'legacy'")
      .get() as { content_hash: string };
    assert.notEqual(migrated.content_hash, "pre-hybrid-hash");
    upsertJobs(db, [makeJob({ id: "legacy" })]);
    const after = db.prepare("SELECT last_seen FROM jobs WHERE id = 'legacy'").get() as {
      last_seen: string;
    };
    assert.equal(after.last_seen, ts, "unchanged non-hybrid legacy row is not rewritten");
    assert.equal(getJob(db, "old-hybrid")?.remote, true);
    assert.equal(getJob(db, "old-hybrid")?.hybrid, false);
    upsertJobs(db, [makeJob({ id: "old-hybrid", remote: false, hybrid: true })]);
    assert.equal(getJob(db, "old-hybrid")?.remote, false);
    assert.equal(getJob(db, "old-hybrid")?.hybrid, true);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clearScores removes scores, rejects and reject stats but keeps jobs", () => {
  const db = open(":memory:");
  upsertJobs(db, [makeJob()]);
  saveScores(db, [{ jobId: "job1", track: "b_senior_em", score: 80, reasons: [], flags: [] }], "m", "h");
  recordRejects(db, [{ jobId: "job1", track: "b_senior_em", reason: "title", title: "Sales Manager" }]);
  const before = stats(db);
  assert.ok(before.scored > 0);
  assert.ok(before.rejects > 0);

  clearScores(db);
  const after = stats(db);
  assert.equal(after.scored, 0);
  assert.equal(after.rejects, 0);
  assert.equal(after.jobs, before.jobs, "jobs survive score invalidation");
});

test("signed index merge adds boards while preserving retirement and updates metadata", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "lever", ident: "retired", name: "Old Name", openRoles: 2 },
    { ats: "greenhouse", ident: "existing", name: "Existing", openRoles: 3 },
  ]);
  for (let i = 0; i < 14; i++) recordBoardMiss(db, "lever", "retired");
  const result = mergeIndexBoards(db, [
    { ats: "lever", ident: "retired", name: "Retired Corp", openRoles: 9, segments: ["tech"] },
    {
      ats: "greenhouse",
      ident: "existing",
      name: "Existing Corp",
      openRoles: 10,
      segments: ["finance"],
    },
    { ats: "smartrecruiters", ident: "new", name: "New Co", openRoles: 4 },
    { ats: "workday", ident: "new.wd1.myworkdayjobs.com/Site", name: "New Workday", openRoles: 1 },
  ]);
  assert.deepEqual(result, { added: 2, total: 4 });
  const all = listBoards(db, false);
  assert.equal(all.length, 4);
  const retired = all.find((board) => board.ident === "retired")!;
  assert.equal(retired.enabled, false, "a retired board is not revived by index sync");
  assert.equal(retired.misses, 14, "merge preserves the retirement miss count");
  assert.equal(retired.name, "Retired Corp");
  assert.equal(retired.openRoles, 9);
  assert.deepEqual(retired.segments, ["tech"]);
  const existing = all.find((board) => board.ident === "existing")!;
  assert.equal(existing.enabled, true);
  assert.equal(existing.name, "Existing Corp");
  assert.equal(existing.openRoles, 10);
  assert.deepEqual(existing.segments, ["finance"]);

  const again = mergeIndexBoards(db, [
    { ats: "smartrecruiters", ident: "new", name: "New Co Renamed", openRoles: 5 },
  ]);
  assert.deepEqual(again, { added: 0, total: 4 });
  assert.equal(
    listBoards(db, false).find((board) => board.ident === "new")?.name,
    "New Co Renamed",
  );
});

test("deactivateMissing scoped to a company batch leaves other companies active", () => {
  const db = open(":memory:");
  upsertJobs(db, [
    makeJob({ id: "a1", source: "greenhouse", company: "Acme" }),
    makeJob({ id: "a2", source: "greenhouse", company: "Acme" }),
    makeJob({ id: "b1", source: "greenhouse", company: "Beta" }),
    makeJob({ id: "c1", source: "lever", company: "Acme" }),
  ]);
  const n = deactivateMissing(db, "greenhouse", ["a1"], ["Acme"]);
  assert.equal(n, 1, "only the missing posting of the fetched company is deactivated");
  const rows = db.prepare("SELECT id, active FROM jobs ORDER BY id").all() as Record<string, unknown>[];
  assert.deepEqual(
    rows.map((row) => [row.id, row.active]),
    [["a1", 1], ["a2", 0], ["b1", 1], ["c1", 1]],
  );
});

test("board collection checkpoints prioritize never-collected and stale boards and honor retries", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "never", name: "Never Co", openRoles: 3 },
    { ats: "greenhouse", ident: "never-big", name: "Never Big", openRoles: 12 },
    { ats: "greenhouse", ident: "stale", name: "Stale Co", openRoles: 9 },
    { ats: "greenhouse", ident: "fresh", name: "Fresh Co", openRoles: 20 },
    { ats: "greenhouse", ident: "failed", name: "Failed Co", openRoles: 12 },
  ]);
  const now = Date.parse("2026-12-28T12:00:00.000Z");
  const minute = 60_000;
  recordBoardSync(db, [
    { ats: "greenhouse", ident: "stale", ok: true, fetched: 4, at: new Date(now - 90 * minute).toISOString() },
    { ats: "greenhouse", ident: "fresh", ok: true, fetched: 4, at: new Date(now - 5 * minute).toISOString() },
    { ats: "greenhouse", ident: "failed", ok: true, fetched: 2, at: new Date(now - 120 * minute).toISOString() },
  ]);
  recordBoardSync(db, [
    { ats: "greenhouse", ident: "failed", ok: false, at: new Date(now - 59 * minute).toISOString() },
  ]);
  const failedSync = db.prepare("SELECT last_success_at, status FROM board_sync WHERE ident = 'failed'").get() as {
    last_success_at: string;
    status: string;
  };
  assert.equal(failedSync.status, "error");
  assert.equal(failedSync.last_success_at, new Date(now - 120 * minute).toISOString(), "failure keeps the last success timestamp");

  const due = listBoardsForCollection(db, { now });
  assert.deepEqual(due.map((board) => board.ident), ["never-big", "never", "stale"]);
  assert.equal(due[1].openRoles, 3);
  assert.equal(due[0].syncFetched, 0);
  const fresh = collectionFreshness(db, { now });
  assert.deepEqual(
    { total: fresh.total, fresh: fresh.fresh, stale: fresh.stale, never: fresh.neverCollected, failed: fresh.failed, due: fresh.due },
    { total: 5, fresh: 1, stale: 2, never: 2, failed: 1, due: 3 },
  );
  const stored = db.prepare("SELECT fetched, status FROM board_sync WHERE ident = 'stale'").get() as {
    fetched: number;
    status: string;
  };
  assert.equal(stored.fetched, 4);
  assert.equal(stored.status, "ok");
  const afterCooldown = listBoardsForCollection(db, { now: now + 2 * 60_000 });
  assert.deepEqual(afterCooldown.map((board) => board.ident), ["never-big", "never", "stale", "failed"]);
});

test("collection freshness respects the plan segment filter", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "lever", ident: "tech", name: "Tech Co", segments: ["tech"] },
    { ats: "lever", ident: "food", name: "Food Co", segments: ["food"] },
  ]);
  const freshness = collectionFreshness(db, { segments: ["food"] });
  assert.equal(freshness.total, 1);
  assert.equal(freshness.neverCollected, 1);
  assert.equal(listBoardsForCollection(db, { segments: ["food"] })[0].ident, "food");
});

test("feed sync checkpoints keep the last success after a failed attempt", () => {
  const db = open(":memory:");
  const okAt = "2026-12-28T10:00:00.000Z";
  recordFeedSync(db, "remoteok", true, 12, okAt);
  recordFeedSync(db, "remoteok", false, 0, "2026-12-28T11:00:00.000Z");
  const feed = getFeedSync(db, "remoteok");
  assert.deepEqual(feed, {
    source: "remoteok",
    lastAttemptAt: "2026-12-28T11:00:00.000Z",
    lastSuccessAt: okAt,
    status: "error",
    fetched: 0,
  });
});

test("opening an older database adds sync tables without touching existing boards or jobs", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-sync-migration-"));
  const path = join(dir, "jobs.db");
  try {
    const legacy = open(path);
    upsertBoards(legacy, [{ ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 7 }]);
    upsertJobs(legacy, [makeJob()]);
    legacy.exec("DROP TABLE board_sync; DROP TABLE feed_sync;");
    legacy.close();

    const db = open(path);
    try {
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        (row) => row.name,
      );
      assert.ok(tables.includes("board_sync"));
      assert.ok(tables.includes("feed_sync"));
      const boards = listBoards(db, false);
      assert.deepEqual(boards.map((b) => [b.ats, b.ident, b.name, b.openRoles, b.enabled]), [
        ["greenhouse", "acme", "Acme", 7, true],
      ]);
      const job = db.prepare("SELECT id, company, active FROM jobs").all() as {
        id: string;
        company: string;
        active: number;
      }[];
      assert.deepEqual(job.map((row) => [row.id, row.company, row.active]), [["job1", "Acme", 1]]);
      assert.equal(collectionFreshness(db).neverCollected, 1);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("collection queries can restrict candidates to enabled market sources", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "gh", name: "GH Co", openRoles: 3 },
    { ats: "lever", ident: "lv", name: "Lever Co", openRoles: 5 },
  ]);
  assert.deepEqual(
    listBoardsForCollection(db, { sources: ["greenhouse"] }).map((board) => board.ident),
    ["gh"],
  );
  const freshness = collectionFreshness(db, { sources: ["greenhouse"] });
  assert.equal(freshness.total, 1);
  assert.equal(freshness.neverCollected, 1);
});

test("upsert transaction hooks roll back with the job writes", () => {
  const db = open(":memory:");
  assert.throws(
    () =>
      upsertJobs(db, [makeJob()], undefined, () => {
        markScorePending(db);
        throw new Error("commit interrupted");
      }),
    /commit interrupted/,
  );
  const jobs = db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number };
  assert.equal(Number(jobs.n), 0, "the job write rolled back");
  const pending = db.prepare("SELECT value FROM meta WHERE key = 'score.pending'").get() as
    | { value: string }
    | undefined;
  assert.equal(pending, undefined, "the pending marker rolled back with the job write");

  let ran = false;
  upsertJobs(db, [makeJob()], undefined, () => {
    ran = true;
  });
  assert.equal(ran, true);
  const committed = db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number };
  assert.equal(Number(committed.n), 1);
});

test("future collection timestamps fail toward collection instead of suppressing it", () => {
  const db = open(":memory:");
  const now = Date.parse("2026-12-28T12:00:00.000Z");
  const future = new Date(now + 60 * 60_000).toISOString();
  upsertBoards(db, [
    { ats: "greenhouse", ident: "future-error", name: "Future Error" },
    { ats: "greenhouse", ident: "future-ok", name: "Future Ok" },
  ]);
  recordBoardSync(db, [{ ats: "greenhouse", ident: "future-error", ok: false, at: future }]);
  recordBoardSync(db, [{ ats: "greenhouse", ident: "future-ok", ok: true, at: future }]);
  assert.deepEqual(
    listBoardsForCollection(db, { now }).map((board) => board.ident).sort(),
    ["future-error", "future-ok"],
  );
  const freshness = collectionFreshness(db, { now });
  assert.equal(freshness.stale, 1, "a future success is not treated as fresh");
  assert.equal(freshness.due, 2);
  assert.equal(freshness.lastSuccessAt, null, "a future timestamp is not shown as last collection");

  recordFeedSync(db, "remoteok", false, 0, future);
  recordFeedSync(db, "adzuna", true, 1, future);
  assert.deepEqual(
    dueFeedSources(db, ["remoteok", "adzuna"], { now }),
    ["remoteok", "adzuna"],
    "future feed timestamps also fail toward collection",
  );
});
