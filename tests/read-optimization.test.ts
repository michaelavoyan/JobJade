import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SEGMENT_IDS, boardsForSegments } from "../src/shared/segments.ts";
import {
  BOARD_SEGMENT_IDS,
  getJob,
  listBoards,
  listCollectionBoards,
  open,
  recordDecision,
  saveScores,
  segmentMaskFromIds,
  topScored,
  upsertBoards,
  upsertJobs,
} from "../src/storage/db.ts";
import { clearDecision } from "../src/engine/decisions.ts";
import type { Job } from "../src/engine/types.ts";
import { openCatalog } from "../src/engine/aggregation/catalog.ts";

function job(id: string, over: Partial<Job> = {}): Job {
  return {
    id,
    source: "test",
    company: "Acme",
    title: "Engineering Manager",
    url: "https://example.com",
    locations: ["Tel Aviv"],
    remote: false,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "IL",
    ...over,
  };
}

test("board segment bit order matches the shared taxonomy", () => {
  assert.deepEqual([...BOARD_SEGMENT_IDS], [...SEGMENT_IDS]);
  assert.equal(segmentMaskFromIds(["tech"]), 1);
  assert.equal(segmentMaskFromIds(["food"]) & segmentMaskFromIds(["tech"]), 0);
  assert.ok((segmentMaskFromIds(["nonprofit"]) & segmentMaskFromIds(["nonprofit"])) !== 0);
});

test("segment board selection uses the shared fallback rule and stores masks", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "tech", name: "Tech Co", segments: ["tech"] },
    { ats: "greenhouse", ident: "food", name: "Food Co", segments: ["food"] },
    { ats: "greenhouse", ident: "unknown", name: "Unknown Co" },
  ]);
  const boards = listCollectionBoards(db);
  const food = boardsForSegments(boards, ["food"]);
  assert.deepEqual(food.map((board) => board.ident).sort(), ["food", "unknown"]);
  assert.equal(
    boards.find((board) => board.ident === "food")?.segmentsMask,
    segmentMaskFromIds(["food"]),
  );

  const unmatched = boardsForSegments(boards, ["healthcare"]);
  assert.deepEqual(unmatched.map((board) => board.ident).sort(), ["food", "tech", "unknown"]);
  assert.equal(boardsForSegments(boards, []).length, 3);
});

test("job_best follows score, decision and job updates", () => {
  const db = open(":memory:");
  upsertJobs(db, [job("a")]);
  saveScores(
    db,
    [
      { jobId: "a", track: "first", score: 60, reasons: ["r1"], flags: [] },
      { jobId: "a", track: "second", score: 90, reasons: ["r2"], flags: [] },
    ],
    "m",
    "h",
  );
  assert.deepEqual(topScored(db, { minScore: 0, limit: 10 }).map((entry) => [entry.track, entry.score]), [
    ["second", 90],
  ]);

  recordDecision(db, "a", "applied");
  assert.equal(topScored(db, { minScore: 0, limit: 10 }).length, 0);
  clearDecision(db, "a");
  assert.equal(topScored(db, { minScore: 0, limit: 10 }).length, 1);

  db.prepare("DELETE FROM scores WHERE track = 'second'").run();
  assert.deepEqual(topScored(db, { minScore: 0, limit: 10 }).map((entry) => [entry.track, entry.score]), [
    ["first", 60],
  ]);

  upsertJobs(db, [job("a", { description: "Changed description." })]);
  assert.equal(topScored(db, { minScore: 0, limit: 10 }).length, 0, "a changed posting drops its scores");
  assert.ok(getJob(db, "a"));
});

test("read queries use the new indexes without temp sorting", () => {
  const db = open(":memory:");
  const plan = (sql: string) =>
    (db.prepare(sql).all() as { detail: string }[]).map((row) => row.detail).join("\n");
  const matches = plan(
    `EXPLAIN QUERY PLAN
     SELECT jb.track, jb.score, s.reasons, s.flags, j.*
     FROM job_best jb
     JOIN jobs j ON j.id = jb.job_id
     JOIN scores s ON s.job_id = jb.job_id AND s.track = jb.track
     LEFT JOIN decisions d ON d.job_id = jb.job_id
     WHERE jb.score >= 65 AND d.job_id IS NULL AND jb.active = 1
     ORDER BY jb.score DESC, jb.job_id LIMIT 15`,
  );
  assert.match(matches, /job_best_open_score/);
  assert.doesNotMatch(matches, /TEMP B-TREE/);

  const unscored = plan(
    "EXPLAIN QUERY PLAN SELECT * FROM jobs WHERE active = 1 AND evaluated = 0 ORDER BY first_seen DESC LIMIT 10",
  );
  assert.match(unscored, /jobs_active_evaluated/);
  assert.doesNotMatch(unscored, /TEMP B-TREE/);

  const boards = plan(
    "EXPLAIN QUERY PLAN SELECT ats, ident FROM boards WHERE enabled = 1 ORDER BY open_roles DESC",
  );
  assert.match(boards, /boards_enabled_roles/);
  assert.doesNotMatch(boards, /TEMP B-TREE/);
});

test("opening an older database migrates board masks and the job read model", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-read-migration-"));
  const path = join(dir, "jobs.db");
  try {
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE boards (
        ats TEXT NOT NULL, ident TEXT NOT NULL, token TEXT, name TEXT NOT NULL,
        open_roles INTEGER, verified_at TEXT, misses INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1, segments TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (ats, ident)
      );
      INSERT INTO boards (ats, ident, name, segments) VALUES ('lever', 'food', 'Food Co', '["food"]');
    `);
    old.close();

    const db = open(path);
    try {
      assert.equal(listBoards(db)[0].segmentsMask, segmentMaskFromIds(["food"]));
      upsertJobs(db, [job("old")]);
      saveScores(db, [{ jobId: "old", track: "t", score: 80, reasons: [], flags: [] }], "m", "h");
      assert.equal(topScored(db, { minScore: 0, limit: 10 }).length, 1);
      db.exec("DELETE FROM job_best; DELETE FROM meta WHERE key = 'read_model.job_best';");
    } finally {
      db.close();
    }
    const reopened = open(path);
    try {
      assert.equal(topScored(reopened, { minScore: 0, limit: 10 }).length, 1);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("catalog export queries use covering indexes", () => {
  const db = openCatalog(":memory:");
  const plan = (sql: string) =>
    (db.prepare(sql).all() as { detail: string }[]).map((row) => row.detail).join("\n");
  const boards = plan(
    "EXPLAIN QUERY PLAN SELECT ats, ident, name, open_roles, company_id FROM boards WHERE country = 'IL' AND active = 1 ORDER BY ats, ident",
  );
  assert.match(boards, /boards_country_order/);
  assert.doesNotMatch(boards, /TEMP B-TREE/);
  const segments = plan(
    "EXPLAIN QUERY PLAN SELECT company_id FROM company_segments WHERE segment_id = 'tech'",
  );
  assert.match(segments, /company_segments_by_segment/);
});
