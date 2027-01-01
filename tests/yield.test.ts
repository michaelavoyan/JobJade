import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listBoards,
  latestBoardYield,
  open,
  saveScores,
  upsertBoards,
  upsertJobs,
} from "../src/storage/db.ts";
import type { Job } from "../src/engine/types.ts";
import {
  pruneBoards,
  recordBoardYield,
  reviveProductiveBoards,
  reviveRetiredBoards,
} from "../src/engine/boards.ts";

function job(id: string, company: string): Job {
  return {
    id,
    source: "greenhouse",
    company,
    title: "Engineering Manager",
    url: "",
    locations: ["Tel Aviv"],
    remote: true,
    hybrid: false,
    description: "Lead.",
    lang: "en",
    country: "IL",
  };
}

function dbWithBoards() {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "a", name: "Acme" },
    { ats: "greenhouse", ident: "b", name: "Beta" },
  ]);
  return db;
}

function seedDead(db: ReturnType<typeof open>, ats: string, ident: string, count: number) {
  const stmt = db.prepare(
    "INSERT INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES (?, ?, ?, 0, 0, 0)",
  );
  for (let i = 0; i < count; i++) {
    stmt.run(ats, ident, new Date(Date.now() - (count - i) * 86_400_000).toISOString());
  }
}

test("yield counts fetched, eligible and matched per board", () => {
  const db = dbWithBoards();
  upsertJobs(db, [job("a1", "Acme"), job("a2", "Acme")]);
  saveScores(
    db,
    [
      { jobId: "a1", track: "b", score: 80, reasons: [], flags: [] },
      { jobId: "a2", track: "b", score: 40, reasons: [], flags: [] },
    ],
    "m",
    "h",
  );

  const result = recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date(Date.now() - 60_000).toISOString(),
    threshold: 65,
    scored: true,
  });

  const acme = result.rows.find((r) => r.name === "Acme")!;
  assert.equal(acme.fetched, 2);
  assert.equal(acme.eligible, 2);
  assert.equal(acme.matched, 1, "only the score at or above the threshold counts");

  const beta = result.rows.find((r) => r.name === "Beta")!;
  assert.deepEqual([beta.fetched, beta.eligible, beta.matched], [0, 0, 0]);
});

test("a board with fourteen empty runs is retired", () => {
  const db = dbWithBoards();
  seedDead(db, "greenhouse", "b", 13);

  const result = recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date(Date.now() - 60_000).toISOString(),
    threshold: 65,
    scored: true,
  });

  assert.deepEqual(result.retired, ["Beta"]);
  assert.equal(listBoards(db, false).find((b) => b.ident === "b")?.enabled, false);
  assert.equal(listBoards(db).some((b) => b.ident === "b"), false, "retired boards are not collected");
});

test("a board that returns postings is never retired for not matching", () => {
  const db = dbWithBoards();
  // Fourteen runs with postings, none of which passed the filter.
  const stmt = db.prepare(
    "INSERT INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES (?, ?, ?, 6, 0, 0)",
  );
  for (let i = 0; i < 14; i++) {
    stmt.run("greenhouse", "b", new Date(Date.now() - (14 - i) * 86_400_000).toISOString());
  }

  const result = recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date(Date.now() - 60_000).toISOString(),
    threshold: 65,
    scored: true,
  });

  assert.deepEqual(result.retired, [], "a live feed is not a dead one");
  assert.equal(listBoards(db, false).find((b) => b.ident === "b")?.enabled, true);
});

test("nothing is retired when the run did not score anything", () => {
  const db = dbWithBoards();
  seedDead(db, "greenhouse", "b", 13);

  recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date(Date.now() - 60_000).toISOString(),
    threshold: 65,
    scored: false,
  });

  assert.equal(listBoards(db, false).find((b) => b.ident === "b")?.enabled, true);
});

test("discovery revives a retired board", () => {
  const db = dbWithBoards();
  seedDead(db, "greenhouse", "b", 13);
  recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date(Date.now() - 60_000).toISOString(),
    threshold: 65,
    scored: true,
  });

  upsertBoards(db, [{ ats: "greenhouse", ident: "b", name: "Beta" }]);
  assert.equal(listBoards(db, false).find((b) => b.ident === "b")?.enabled, true);
});

test("the latest yield is readable for status", () => {
  const db = dbWithBoards();
  recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date(Date.now() - 60_000).toISOString(),
    threshold: 65,
    scored: true,
  });

  assert.equal(latestBoardYield(db).length, 2);
});

function addYieldHistory(db: ReturnType<typeof open>, ats: string, ident: string, fetched: number, runs = 14) {
  for (let i = 0; i < runs; i++) {
    db.prepare(
      "INSERT INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES (?, ?, ?, ?, 0, 0)",
    ).run(ats, ident, new Date(Date.now() - i * 86_400_000).toISOString(), fetched);
  }
}

test("pruning retires only boards with 14 consecutive zero-fetch runs", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "a", name: "Acme" },
    { ats: "greenhouse", ident: "b", name: "Beta" },
    { ats: "greenhouse", ident: "d", name: "Dead" },
    { ats: "greenhouse", ident: "n", name: "New" },
  ]);
  addYieldHistory(db, "greenhouse", "a", 3);
  addYieldHistory(db, "greenhouse", "b", 1);
  addYieldHistory(db, "greenhouse", "d", 0);
  addYieldHistory(db, "greenhouse", "n", 0, 5);

  const result = pruneBoards(db);
  assert.deepEqual(result.disabled, ["Dead"]);
  assert.equal(result.kept, 3);
  assert.deepEqual(listBoards(db).map((b) => b.name).sort(), ["Acme", "Beta", "New"]);
});

test("a pruned board can be revived by name or wholesale", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "a", name: "Acme" },
    { ats: "greenhouse", ident: "b", name: "Beta" },
  ]);
  for (const ident of ["a", "b"]) {
    addYieldHistory(db, "greenhouse", ident, 0);
  }
  const pruned = pruneBoards(db);
  assert.equal(pruned.disabled.length, 2);
  assert.equal(listBoards(db).length, 0);

  assert.equal(reviveRetiredBoards(db, { name: "acme" }).revived, 1);
  assert.deepEqual(listBoards(db).map((b) => b.name), ["Acme"]);

  assert.equal(reviveRetiredBoards(db, { all: true }).revived, 1);
  assert.equal(listBoards(db).length, 2);
});

test("a board with an old good score is not retired while it keeps fetching", () => {
  const db = dbWithBoards();
  // Thirteen prior runs that returned postings: a live feed, not a dead one.
  const live = db.prepare(
    "INSERT INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES (?, ?, ?, 6, 0, 0)",
  );
  for (let i = 0; i < 13; i++) {
    live.run("greenhouse", "b", new Date(Date.now() - (13 - i) * 86_400_000).toISOString());
  }
  upsertJobs(db, [job("b1", "Beta")]);
  saveScores(db, [{ jobId: "b1", track: "b", score: 90, reasons: [], flags: [] }], "m", "h");
  // The score belongs to an earlier run, not this one.
  db.prepare("UPDATE scores SET scored_at = ?").run(
    new Date(Date.now() - 30 * 86_400_000).toISOString(),
  );

  const result = recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date().toISOString(),
    threshold: 65,
    scored: true,
  });

  assert.deepEqual(result.retired, [], "a productive board is not empty");
  assert.equal(result.rows.find((r) => r.name === "Beta")?.eligible, 1);
});

test("a disabled board with stored postings is re-enabled", () => {
  const db = dbWithBoards();
  upsertJobs(db, [job("b1", "Beta")]);
  db.prepare("UPDATE boards SET enabled = 0 WHERE ident = 'b'").run();

  reviveProductiveBoards(db);
  assert.ok(listBoards(db, false).find((b) => b.ident === "b")?.enabled);

  db.prepare("UPDATE boards SET enabled = 0 WHERE ident = 'b'").run();
  reviveProductiveBoards(db);
  assert.ok(listBoards(db, false).find((b) => b.ident === "b")?.enabled, "and again next run");
});

test("board yield can use this run's collected counts without last_seen writes", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "a", name: "Acme" },
    { ats: "lever", ident: "b", name: "Beta" },
  ]);
  upsertJobs(db, [job("one", "Acme"), job("two", "Acme")]);
  db.prepare("UPDATE jobs SET last_seen = ?").run("2020-01-01T00:00:00.000Z");
  const result = recordBoardYield(db, {
    at: new Date().toISOString(),
    runStart: new Date().toISOString(),
    threshold: 65,
    scored: true,
    fetched: { "greenhouse\u0000acme": 2 },
  });
  assert.equal(result.rows.find((r) => r.name === "Acme")?.fetched, 2);
  assert.equal(result.rows.find((r) => r.name === "Beta")?.fetched, 0);
});


test("dead-feed pruning ignores insufficient/mixed windows and survives repair", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "few", name: "Few" },
    { ats: "greenhouse", ident: "mixed", name: "Mixed" },
    { ats: "greenhouse", ident: "oldrun", name: "OldRun" },
    { ats: "greenhouse", ident: "dead", name: "Dead" },
  ]);
  addYieldHistory(db, "greenhouse", "few", 0, 13);
  addYieldHistory(db, "greenhouse", "mixed", 0);
  db.prepare(
    "INSERT INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES ('greenhouse','mixed',?,1,0,0)",
  ).run(new Date(Date.now() - 3600_000).toISOString());
  addYieldHistory(db, "greenhouse", "oldrun", 1, 3);
  addYieldHistory(db, "greenhouse", "dead", 0);

  const result = pruneBoards(db);
  assert.deepEqual(result.disabled, ["Dead"]);
  assert.equal(result.kept, 3);
  assert.equal(listBoards(db, false).find((b) => b.name === "Dead")?.enabled, false);

  // Stored postings from a dead feed must not auto-revive the board.
  upsertJobs(db, [job("dead-job", "Dead")]);
  reviveProductiveBoards(db);
  assert.equal(listBoards(db, false).find((b) => b.name === "Dead")?.enabled, false);
});


test("repair revives legacy quiet-rule boards but not dead-feed retirements", () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "legacy", name: "Legacy" },
    { ats: "greenhouse", ident: "dead", name: "Dead" },
  ]);
  db.prepare("UPDATE boards SET enabled = 0 WHERE ident IN ('legacy','dead')").run();
  upsertJobs(db, [job("legacy-job", "Legacy"), job("dead-job", "Dead")]);
  addYieldHistory(db, "greenhouse", "legacy", 0, 1);
  addYieldHistory(db, "greenhouse", "dead", 0, 14);
  db.prepare(
    "INSERT INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES ('greenhouse','dead',?,1,0,0)",
  ).run(new Date(Date.now() - 30 * 86_400_000).toISOString());

  reviveProductiveBoards(db);
  assert.equal(listBoards(db, false).find((b) => b.name === "Legacy")?.enabled, true);
  assert.equal(listBoards(db, false).find((b) => b.name === "Dead")?.enabled, false);
});


test("engine board commands return typed prune and revive results", () => {
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "a", name: "Acme" }]);
  addYieldHistory(db, "greenhouse", "a", 0);
  const pruned = pruneBoards(db);
  assert.deepEqual(pruned.disabled, ["Acme"]);
  assert.equal(pruned.kept, 0);
  assert.equal(pruned.retireRuns, 14);
  assert.deepEqual(reviveRetiredBoards(db, { name: "acme" }), { revived: 1 });
  assert.equal(listBoards(db).length, 1);
});
