import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dbPath, nowIso } from "../engine/util.ts";
import {
  isStage,
  SEGMENT_IDS,
  STAGES,
  type Job,
  type Lang,
  type ScoredJob,
  type Score,
  type SourceError,
  type Stage,
} from "../engine/types.ts";

type Row = Record<string, unknown>;

/** Bit order for boards.segments_mask; the taxonomy order is the mask ABI. */
export const BOARD_SEGMENT_IDS = SEGMENT_IDS;

export function segmentMaskFromIds(segments: readonly string[]): number {
  let mask = 0;
  for (const raw of segments) {
    const id = raw.trim().toLowerCase();
    const index = BOARD_SEGMENT_IDS.indexOf(id);
    if (index >= 0) mask |= 1 << index;
  }
  return mask;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id               TEXT PRIMARY KEY,
  source           TEXT NOT NULL,
  company          TEXT NOT NULL,
  title            TEXT NOT NULL,
  url              TEXT NOT NULL,
  locations        TEXT NOT NULL,
  remote           INTEGER NOT NULL DEFAULT 0,
  description      TEXT NOT NULL,
  description_hash TEXT NOT NULL,
  posted_at        TEXT,
  comp             TEXT,
  lang             TEXT NOT NULL DEFAULT 'und',
  country          TEXT NOT NULL DEFAULT '',
  first_seen       TEXT NOT NULL,
  last_seen        TEXT NOT NULL,
  active           INTEGER NOT NULL DEFAULT 1,
  evaluated        INTEGER NOT NULL DEFAULT 0
);

-- Content fingerprints live outside jobs so seeding them never rewrites a
-- posting row or fires the jobs update trigger.
CREATE TABLE IF NOT EXISTS job_hashes (
  job_id       TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL
);

-- Append-only. The decisions table holds the current state; this holds what
-- happened to it.
-- Restoring a hidden posting clears the decision, and without this the fact
-- that a choice was ever made disappeared with it.
CREATE TABLE IF NOT EXISTS decision_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  label  TEXT,
  note   TEXT,
  action TEXT NOT NULL,
  at     TEXT NOT NULL
);

-- Names already probed by keyless discovery, so a daily run does not ask the
-- same companies again.
CREATE TABLE IF NOT EXISTS discovery_attempts (
  name    TEXT PRIMARY KEY,
  at      TEXT NOT NULL,
  outcome TEXT
);

-- What each board produced per run, so a board that never yields can retire.
-- Every plan the agent produced, with its result, so yesterday can be explained.
CREATE TABLE IF NOT EXISTS policy_runs (
  id      TEXT PRIMARY KEY,
  at      TEXT NOT NULL,
  version TEXT NOT NULL,
  plan    TEXT NOT NULL,
  result  TEXT,
  run_id  TEXT
);

CREATE TABLE IF NOT EXISTS board_yield (
  ats      TEXT NOT NULL,
  ident    TEXT NOT NULL,
  at       TEXT NOT NULL,
  fetched  INTEGER NOT NULL,
  eligible INTEGER NOT NULL,
  matched  INTEGER NOT NULL,
  PRIMARY KEY (ats, ident, at)
);

CREATE TABLE IF NOT EXISTS scores (
  job_id       TEXT NOT NULL,
  track        TEXT NOT NULL,
  score        INTEGER NOT NULL,
  reasons      TEXT NOT NULL,
  flags        TEXT NOT NULL,
  model        TEXT NOT NULL,
  profile_hash TEXT NOT NULL,
  scored_at    TEXT NOT NULL,
  variant      TEXT NOT NULL DEFAULT 'baseline',
  learning_at  TEXT,
  learning_version TEXT,
  PRIMARY KEY (job_id, track)
);

-- Read-optimized one-row-per-posting summary. Maintained by triggers so the
-- Matches query never runs a correlated score subquery.
CREATE TABLE IF NOT EXISTS job_best (
  job_id        TEXT PRIMARY KEY,
  track         TEXT NOT NULL,
  score         INTEGER NOT NULL,
  active        INTEGER NOT NULL,
  remote        INTEGER NOT NULL,
  title_lower   TEXT NOT NULL,
  company_lower TEXT NOT NULL,
  first_seen    TEXT NOT NULL
);

-- Constraints inferred from the user's own notes. Never applied until the
-- user confirms them: a misread note must not narrow a search silently.
CREATE TABLE IF NOT EXISTS learning_constraints (
  id      TEXT PRIMARY KEY,
  kind    TEXT NOT NULL,
  value   TEXT,
  note    TEXT NOT NULL,
  job_id  TEXT,
  status  TEXT NOT NULL DEFAULT 'proposed',
  at      TEXT NOT NULL
);

-- The same posting scored without learning, so the two can be compared.
CREATE TABLE IF NOT EXISTS shadow_scores (
  job_id TEXT NOT NULL,
  track  TEXT NOT NULL,
  score  INTEGER NOT NULL,
  model  TEXT NOT NULL,
  version TEXT,
  at     TEXT NOT NULL,
  PRIMARY KEY (job_id, track)
);

-- Every derivation that influenced a score. Kept so a past score can be
-- explained, and so a rules change invalidates old comparisons instead of
-- silently mixing them.
CREATE TABLE IF NOT EXISTS learning_runs (
  id      TEXT PRIMARY KEY,
  at      TEXT NOT NULL,
  labels  INTEGER NOT NULL,
  version TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rejects (
  job_id TEXT NOT NULL,
  track  TEXT NOT NULL,
  reason TEXT NOT NULL,
  at     TEXT NOT NULL,
  PRIMARY KEY (job_id, track)
);

-- Aggregate counts for every filter reason. The rejects table only keeps a
-- bounded sample of rows (see recordRejects) so a run dropping ~30k postings
-- does not write ~30k rows into the browser database.
CREATE TABLE IF NOT EXISTS reject_stats (
  reason TEXT PRIMARY KEY,
  n      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
  job_id TEXT PRIMARY KEY,
  label  TEXT NOT NULL,
  note   TEXT,
  at     TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS boards (
  ats         TEXT NOT NULL,
  ident       TEXT NOT NULL,
  token       TEXT,
  name        TEXT NOT NULL,
  open_roles  INTEGER,
  verified_at TEXT,
  misses      INTEGER NOT NULL DEFAULT 0,
  enabled     INTEGER NOT NULL DEFAULT 1,
  segments    TEXT NOT NULL DEFAULT '[]',
  segments_mask INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ats, ident)
);

CREATE TABLE IF NOT EXISTS board_sync (
  ats             TEXT NOT NULL,
  ident           TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  last_success_at TEXT,
  status          TEXT NOT NULL,
  fetched         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ats, ident)
);

CREATE TABLE IF NOT EXISTS feed_sync (
  source          TEXT PRIMARY KEY,
  last_attempt_at TEXT NOT NULL,
  last_success_at TEXT,
  status          TEXT NOT NULL,
  fetched         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id         TEXT PRIMARY KEY,
  started    TEXT NOT NULL,
  finished   TEXT,
  collected  INTEGER NOT NULL DEFAULT 0,
  new_jobs   INTEGER NOT NULL DEFAULT 0,
  filtered   INTEGER NOT NULL DEFAULT 0,
  scored     INTEGER NOT NULL DEFAULT 0,
  tokens_in  INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd   REAL NOT NULL DEFAULT 0,
  errors     TEXT
);

CREATE INDEX IF NOT EXISTS jobs_company ON jobs(company);
CREATE INDEX IF NOT EXISTS jobs_first_seen ON jobs(first_seen);
CREATE INDEX IF NOT EXISTS scores_track ON scores(track, score DESC);
CREATE INDEX IF NOT EXISTS scores_job_score ON scores(job_id, score DESC);
CREATE INDEX IF NOT EXISTS scores_score ON scores(score DESC);
CREATE INDEX IF NOT EXISTS boards_enabled_roles ON boards(enabled, open_roles DESC);
CREATE INDEX IF NOT EXISTS rejects_reason ON rejects(reason);
CREATE INDEX IF NOT EXISTS job_best_open_score ON job_best(active, score DESC, job_id);

CREATE TRIGGER IF NOT EXISTS jobs_best_ai AFTER INSERT ON jobs BEGIN
  INSERT OR REPLACE INTO job_best
    (job_id, track, score, active, remote, title_lower, company_lower, first_seen)
  SELECT NEW.id, s.track, s.score, NEW.active, NEW.remote,
         lower(NEW.title), lower(NEW.company), NEW.first_seen
  FROM scores s WHERE s.job_id = NEW.id
  ORDER BY s.score DESC, s.rowid ASC LIMIT 1;
END;

CREATE TRIGGER IF NOT EXISTS jobs_best_au AFTER UPDATE ON jobs BEGIN
  UPDATE job_best SET
    active = NEW.active,
    remote = NEW.remote,
    title_lower = lower(NEW.title),
    company_lower = lower(NEW.company),
    first_seen = NEW.first_seen
  WHERE job_id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS jobs_best_ad AFTER DELETE ON jobs BEGIN
  DELETE FROM job_best WHERE job_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS scores_best_ai AFTER INSERT ON scores BEGIN
  DELETE FROM job_best WHERE job_id = NEW.job_id;
  INSERT INTO job_best
    (job_id, track, score, active, remote, title_lower, company_lower, first_seen)
  SELECT j.id, s.track, s.score, j.active, j.remote,
         lower(j.title), lower(j.company), j.first_seen
  FROM jobs j JOIN scores s ON s.job_id = j.id
  WHERE j.id = NEW.job_id
  ORDER BY s.score DESC, s.rowid ASC LIMIT 1;
END;

CREATE TRIGGER IF NOT EXISTS scores_best_au AFTER UPDATE ON scores BEGIN
  DELETE FROM job_best WHERE job_id = NEW.job_id;
  INSERT INTO job_best
    (job_id, track, score, active, remote, title_lower, company_lower, first_seen)
  SELECT j.id, s.track, s.score, j.active, j.remote,
         lower(j.title), lower(j.company), j.first_seen
  FROM jobs j JOIN scores s ON s.job_id = j.id
  WHERE j.id = NEW.job_id
  ORDER BY s.score DESC, s.rowid ASC LIMIT 1;
END;

CREATE TRIGGER IF NOT EXISTS scores_best_ad AFTER DELETE ON scores BEGIN
  DELETE FROM job_best WHERE job_id = OLD.job_id;
  INSERT INTO job_best
    (job_id, track, score, active, remote, title_lower, company_lower, first_seen)
  SELECT j.id, s.track, s.score, j.active, j.remote,
         lower(j.title), lower(j.company), j.first_seen
  FROM jobs j JOIN scores s ON s.job_id = j.id
  WHERE j.id = OLD.job_id
  ORDER BY s.score DESC, s.rowid ASC LIMIT 1;
END;
`;

/** The Node database with the browser shim's optional snapshot method. */
export interface Db extends DatabaseSync {
  /** Present only on the browser shim; Node snapshots via VACUUM INTO. */
  export?(): Uint8Array;
}

export function open(path: string = dbPath()): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Existing databases predate the evaluated column. */
function migrate(db: Db): void {
  const columns = db.prepare("PRAGMA table_info(jobs)").all() as Row[];
  if (!columns.some((c) => String(c.name) === "evaluated")) {
    db.exec("ALTER TABLE jobs ADD COLUMN evaluated INTEGER NOT NULL DEFAULT 0");
  }
  const decisionColumns = db.prepare("PRAGMA table_info(decisions)").all() as Row[];
  if (!decisionColumns.some((c) => String(c.name) === "updated_at")) {
    db.exec("ALTER TABLE decisions ADD COLUMN updated_at TEXT");
  }
  const scoreColumns = db.prepare("PRAGMA table_info(scores)").all() as Row[];
  if (!scoreColumns.some((c) => String(c.name) === "variant")) {
    db.exec("ALTER TABLE scores ADD COLUMN variant TEXT NOT NULL DEFAULT 'baseline'");
  }
  if (!scoreColumns.some((c) => String(c.name) === "learning_at")) {
    db.exec("ALTER TABLE scores ADD COLUMN learning_at TEXT");
  }
  if (!scoreColumns.some((c) => String(c.name) === "learning_version")) {
    db.exec("ALTER TABLE scores ADD COLUMN learning_version TEXT");
  }
  const shadowColumns = db.prepare("PRAGMA table_info(shadow_scores)").all() as Row[];
  if (!shadowColumns.some((c) => String(c.name) === "version")) {
    db.exec("ALTER TABLE shadow_scores ADD COLUMN version TEXT");
  }
  const boardColumns = db.prepare("PRAGMA table_info(boards)").all() as Row[];
  if (!boardColumns.some((c) => String(c.name) === "segments")) {
    db.exec("ALTER TABLE boards ADD COLUMN segments TEXT NOT NULL DEFAULT '[]'");
  }
  if (!boardColumns.some((c) => String(c.name) === "segments_mask")) {
    db.exec("ALTER TABLE boards ADD COLUMN segments_mask INTEGER NOT NULL DEFAULT 0");
  }
  const legacySegments = db
    .prepare("SELECT rowid, segments FROM boards WHERE segments_mask = 0 AND segments <> '[]'")
    .all() as Row[];
  if (legacySegments.length) {
    const updateMask = db.prepare("UPDATE boards SET segments_mask = ? WHERE rowid = ?");
    for (const row of legacySegments) {
      const ids = parseJsonArray(String(row.segments));
      const mask = segmentMaskFromIds(ids);
      if (mask) updateMask.run(mask, row.rowid as number);
    }
  }
  db.exec("CREATE INDEX IF NOT EXISTS jobs_active_evaluated ON jobs(active, evaluated, first_seen DESC)");
  db.exec("CREATE INDEX IF NOT EXISTS jobs_source_active ON jobs(source, active)");
  db.exec("CREATE INDEX IF NOT EXISTS boards_segments_mask ON boards(enabled, segments_mask)");
  const rejectStats = db.prepare("SELECT COUNT(*) AS n FROM reject_stats").get() as Row;
  if (Number(rejectStats.n) === 0) {
    db.exec(
      "INSERT OR IGNORE INTO reject_stats (reason, n) SELECT reason, COUNT(*) FROM rejects GROUP BY reason",
    );
  }
  const readModel = db
    .prepare("SELECT value FROM meta WHERE key = 'read_model.job_best'")
    .get() as Row | undefined;
  if (!readModel) {
    db.exec("DELETE FROM job_best");
    db.exec(
      `INSERT INTO job_best
         (job_id, track, score, active, remote, title_lower, company_lower, first_seen)
       SELECT j.id, s.track, s.score, j.active, j.remote,
              lower(j.title), lower(j.company), j.first_seen
       FROM jobs j JOIN scores s ON s.job_id = j.id
       WHERE s.rowid = (
         SELECT s2.rowid FROM scores s2 WHERE s2.job_id = j.id
         ORDER BY s2.score DESC, s2.rowid ASC LIMIT 1
       )`,
    );
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('read_model.job_best', '1')").run();
  }
}

/** Change detection only: the storage layer does not depend on enrichment. */
function contentHash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 24);
}

interface ExistingJobRow {
  description_hash: string;
  content_hash: string;
  active: number;
}

interface JobContentFields {
  source: string;
  company: string;
  title: string;
  url: string;
  locations: string;
  remote: number;
  description_hash: string;
  posted_at: string | null;
  comp: string | null;
  lang: string;
  country: string;
  active: number;
}

function jobContentHash(fields: JobContentFields): string {
  return createHash("sha1")
    .update(
      JSON.stringify([
        fields.source,
        fields.company,
        fields.title,
        fields.url,
        fields.locations,
        fields.remote,
        fields.description_hash,
        fields.posted_at,
        fields.comp,
        fields.lang,
        fields.country,
        fields.active,
      ]),
    )
    .digest("hex")
    .slice(0, 24);
}

export function upsertJobs(
  db: Db,
  jobs: Job[],
  onChanged?: (id: string, kind: "insert" | "rescore") => void,
): { inserted: number; updated: number; rescored: number } {
  const hashes = new Map<string, string>();
  for (const row of db.prepare("SELECT job_id, content_hash FROM job_hashes").all() as Row[]) {
    hashes.set(String(row.job_id), String(row.content_hash));
  }

  const existing = new Map<string, ExistingJobRow>();
  let missingHash = false;
  for (const row of db.prepare("SELECT id, description_hash, active FROM jobs").all() as Row[]) {
    const id = String(row.id);
    const contentHash = hashes.get(id) ?? "";
    if (!contentHash) missingHash = true;
    existing.set(id, {
      description_hash: String(row.description_hash),
      content_hash: contentHash,
      active: Number(row.active),
    });
  }

  // Legacy rows predate job_hashes. Fingerprint them from the full row so the
  // first upsert can seed hashes without rewriting jobs (which would fire the
  // job_best trigger for every row on startup).
  const hashBackfills: Array<[string, string]> = [];
  if (missingHash) {
    const legacyRows = db
      .prepare(
        `SELECT id, source, company, title, url, locations, remote, description_hash,
                posted_at, comp, lang, country, active
         FROM jobs`,
      )
      .all() as Row[];
    for (const row of legacyRows) {
      const id = String(row.id);
      const prev = existing.get(id);
      if (!prev || prev.content_hash) continue;
      const storedHash = jobContentHash({
        source: String(row.source),
        company: String(row.company),
        title: String(row.title),
        url: String(row.url),
        locations: String(row.locations),
        remote: Number(row.remote),
        description_hash: String(row.description_hash),
        posted_at:
          row.posted_at === null || row.posted_at === undefined ? null : String(row.posted_at),
        comp: row.comp === null || row.comp === undefined ? null : String(row.comp),
        lang: String(row.lang),
        country: String(row.country),
        active: Number(row.active),
      });
      prev.content_hash = storedHash;
      hashBackfills.push([id, storedHash]);
    }
  }

  const insert = db.prepare(`
    INSERT INTO jobs (id, source, company, title, url, locations, remote, description,
                      description_hash, posted_at, comp, lang, country, first_seen, last_seen, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(id) DO UPDATE SET
      url = excluded.url,
      locations = excluded.locations,
      remote = excluded.remote,
      description = excluded.description,
      description_hash = excluded.description_hash,
      posted_at = excluded.posted_at,
      comp = excluded.comp,
      lang = excluded.lang,
      last_seen = excluded.last_seen,
      active = 1
  `);
  const saveHash = db.prepare(`
    INSERT INTO job_hashes (job_id, content_hash) VALUES (?, ?)
    ON CONFLICT(job_id) DO UPDATE SET content_hash = excluded.content_hash
  `);
  const dropScores = db.prepare("DELETE FROM scores WHERE job_id = ?");

  let inserted = 0;
  let updated = 0;
  let rescored = 0;
  const ts = nowIso();

  db.exec("BEGIN");
  try {
    for (const [id, hash] of hashBackfills) saveHash.run(id, hash);
    for (const j of jobs) {
      const dh = contentHash(j.description);
      const prev = existing.get(j.id);
      const compJson = j.comp ? JSON.stringify(j.comp) : null;
      const locationsJson = JSON.stringify(j.locations);
      const ch = jobContentHash({
        source: j.source,
        company: j.company,
        title: j.title,
        url: j.url,
        locations: locationsJson,
        remote: j.remote ? 1 : 0,
        description_hash: dh,
        posted_at: j.postedAt ?? null,
        comp: compJson,
        lang: j.lang,
        country: j.country,
        active: 1,
      });
      if (prev) {
        updated++;
        // Untouched postings need no write; rewriting 31k rows and their
        // job_best trigger in browser SQLite dominated repeat-run collection.
        if (prev.active === 1 && prev.content_hash === ch) continue;
      }
      insert.run(
        j.id,
        j.source,
        j.company,
        j.title,
        j.url,
        locationsJson,
        j.remote ? 1 : 0,
        j.description,
        dh,
        j.postedAt ?? null,
        compJson,
        j.lang,
        j.country,
        ts,
        ts,
      );
      saveHash.run(j.id, ch);
      if (!prev) {
        inserted++;
        onChanged?.(j.id, "insert");
      } else if (prev.description_hash !== dh) {
        dropScores.run(j.id);
        db.prepare("UPDATE jobs SET evaluated = 0 WHERE id = ?").run(j.id);
        rescored++;
        onChanged?.(j.id, "rescore");
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { inserted, updated, rescored };
}

/**
 * Mark postings no longer present at their source as inactive.
 *
 * With `companies`, only postings belonging to those companies are checked, so
 * collecting one board batch cannot deactivate postings from uncollected boards.
 */
export function deactivateMissing(
  db: Db,
  source: string,
  seenIds: string[],
  companies?: readonly string[],
): number {
  if (companies && companies.length === 0) return 0;
  const rows = db
    .prepare("SELECT id, company FROM jobs WHERE source = ? AND active = 1")
    .all(source) as Row[];
  const seen = new Set(seenIds);
  const scope = companies
    ? new Set(companies.map((name) => name.trim().toLowerCase()))
    : null;
  const stmt = db.prepare("UPDATE jobs SET active = 0 WHERE id = ?");
  let n = 0;
  for (const r of rows) {
    if (scope && !scope.has(String(r.company).trim().toLowerCase())) continue;
    const id = String(r.id);
    if (!seen.has(id)) {
      stmt.run(id);
      n++;
    }
  }
  return n;
}

export function unscoredJobs(db: Db, limit: number): Job[] {
  const rows = db
    .prepare(
      `SELECT * FROM jobs
       WHERE active = 1 AND evaluated = 0
       ORDER BY first_seen DESC LIMIT ?`,
    )
    .all(limit) as Row[];
  return rows.map(rowToJob);
}

/**
 * Every active posting for a deterministic prefilter pass. The scorer decides
 * what still needs the model from the stored scores, so rejected postings never
 * need a per-row evaluated write.
 */
/**
 * Active postings for the deterministic prefilter without copying every large
 * description out of SQLite. Callers fetch full rows only for kept postings.
 */
export function activeJobCandidates(db: Db, limit: number): Job[] {
  const rows = db
    .prepare(
      `SELECT id, source, company, title, url, locations, remote, '' AS description,
              posted_at, comp, lang, country
       FROM jobs
       WHERE active = 1
       ORDER BY first_seen DESC LIMIT ?`,
    )
    .all(limit) as Row[];
  return rows.map(rowToJob);
}

/** Active postings from a small set of feed sources (kept across runs). */
export function activeJobsForSources(db: Db, sources: readonly string[], limit = 10_000): Job[] {
  if (!sources.length) return [];
  const placeholders = sources.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT * FROM jobs WHERE active = 1 AND source IN (${placeholders})
       ORDER BY first_seen DESC LIMIT ?`,
    )
    .all(...sources, limit) as Row[];
  return rows.map(rowToJob);
}

/** Active postings by id, loaded in bounded IN batches. */
export function jobsByIds(db: Db, ids: readonly string[]): Job[] {
  const unique = [...new Set(ids)];
  const jobs: Job[] = [];
  for (let i = 0; i < unique.length; i += 400) {
    const chunk = unique.slice(i, i + 400);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM jobs WHERE active = 1 AND id IN (${placeholders})`,
      )
      .all(...chunk) as Row[];
    jobs.push(...rows.map(rowToJob));
  }
  return jobs;
}

export function activeJobs(db: Db, limit: number): Job[] {
  const rows = db
    .prepare(
      `SELECT * FROM jobs
       WHERE active = 1
       ORDER BY first_seen DESC LIMIT ?`,
    )
    .all(limit) as Row[];
  return rows.map(rowToJob);
}

/** Posting ids that already have at least one stored score. */
export function scoredJobIds(db: Db): Set<string> {
  const rows = db.prepare("SELECT DISTINCT job_id FROM scores").all() as Row[];
  return new Set(rows.map((row) => String(row.job_id)));
}

/**
 * A job counts as evaluated once it has been through the filters, whether it
 * was scored or rejected. Without this, a job that failed the model call is
 * either retried forever or hidden forever — both are wrong.
 */
export function markEvaluated(db: Db, ids: string[]): void {
  if (!ids.length) return;
  const unique = [...new Set(ids)];
  db.exec("BEGIN");
  try {
    // One statement per 400 ids instead of one per posting: the browser
    // database is slow per statement and a large prefilter rejects ~30k rows.
    for (let i = 0; i < unique.length; i += 400) {
      const chunk = unique.slice(i, i + 400);
      const placeholders = chunk.map(() => "?").join(",");
      db.prepare(`UPDATE jobs SET evaluated = 1 WHERE id IN (${placeholders})`).run(...chunk);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export interface Board {
  ats: string;
  ident: string;
  token?: string;
  name: string;
  openRoles?: number;
  verifiedAt?: string;
  misses: number;
  enabled: boolean;
  segments: string[];
  segmentsMask: number;
}

export type BoardInput = {
  ats: string;
  ident: string;
  token?: string;
  name: string;
  openRoles?: number;
  segments?: string[];
};

/** Index boards use `roles`; callers must map it explicitly to `openRoles`. */
type MergeBoardInput = BoardInput & { roles?: never };

const BOARD_INSERT = `
  INSERT INTO boards (ats, ident, token, name, open_roles, verified_at, misses, enabled, segments, segments_mask)
  VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?)
`;

function writeBoardRows(db: Db, boards: BoardInput[], conflictUpdate: string): void {
  if (!boards.length) return;
  const stmt = db.prepare(`${BOARD_INSERT}
  ON CONFLICT(ats, ident) DO UPDATE SET
    ${conflictUpdate}
  `);
  const at = nowIso();
  db.exec("BEGIN");
  try {
    for (const b of boards) {
      const segments = [...new Set((b.segments ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))].sort();
      stmt.run(
        b.ats,
        b.ident,
        b.token ?? null,
        b.name,
        b.openRoles ?? null,
        at,
        JSON.stringify(segments),
        segmentMaskFromIds(segments),
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * The tenant directory. ATS platforms have no index of their customers, so
 * discovery finds them and this table remembers them; collect reads it instead
 * of requiring a hand-maintained list.
 */
export function upsertBoards(db: Db, boards: BoardInput[]): number {
  if (!boards.length) return 0;
  writeBoardRows(
    db,
    boards,
    `token = COALESCE(excluded.token, boards.token),
    name = excluded.name,
    open_roles = excluded.open_roles,
    verified_at = excluded.verified_at,
    misses = 0,
    enabled = 1,
    segments = CASE WHEN excluded.segments <> '[]' THEN excluded.segments ELSE boards.segments END,
    segments_mask = CASE WHEN excluded.segments_mask <> 0 THEN excluded.segments_mask ELSE boards.segments_mask END`,
  );
  return boards.length;
}

/**
 * Merge a verified signed-index snapshot into the local directory.
 *
 * New boards enter enabled; existing boards keep their local enabled/misses
 * state (a retired dead feed is not revived by a directory refresh) while
 * locator metadata and segments stay current.
 */
export function mergeIndexBoards(
  db: Db,
  boards: MergeBoardInput[],
): { added: number; total: number } {
  if (!boards.length) return { added: 0, total: listBoards(db, false).length };
  const existing = new Set(
    (db.prepare("SELECT ats, ident FROM boards").all() as Row[]).map(
      (row) => `${String(row.ats)}:${String(row.ident)}`,
    ),
  );
  let added = 0;
  for (const board of boards) {
    const key = `${board.ats}:${board.ident}`;
    if (!existing.has(key)) {
      added++;
      existing.add(key);
    }
  }
  writeBoardRows(
    db,
    boards,
    `token = COALESCE(excluded.token, boards.token),
    name = excluded.name,
    open_roles = COALESCE(excluded.open_roles, boards.open_roles),
    segments = CASE WHEN excluded.segments <> '[]' THEN excluded.segments ELSE boards.segments END,
    segments_mask = CASE WHEN excluded.segments_mask <> 0 THEN excluded.segments_mask ELSE boards.segments_mask END`,
  );
  return { added, total: listBoards(db, false).length };
}

export type SyncStatus = "ok" | "error";

export interface BoardSyncRecord {
  ats: string;
  ident: string;
  ok: boolean;
  fetched?: number;
  at?: string;
}

/** Persist one collection batch's per-board outcomes atomically. */
export function recordBoardSync(
  db: Db,
  results: readonly BoardSyncRecord[],
  at = nowIso(),
): void {
  if (!results.length) return;
  const stmt = db.prepare(`
    INSERT INTO board_sync (ats, ident, last_attempt_at, last_success_at, status, fetched)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(ats, ident) DO UPDATE SET
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = CASE WHEN excluded.status = 'ok' THEN excluded.last_success_at ELSE board_sync.last_success_at END,
      status = excluded.status,
      fetched = excluded.fetched
  `);
  db.exec("BEGIN");
  try {
    for (const entry of results) {
      const stamp = entry.at ?? at;
      const status = entry.ok ? "ok" : "error";
      stmt.run(
        entry.ats,
        entry.ident,
        stamp,
        status === "ok" ? stamp : null,
        status,
        entry.fetched ?? 0,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export interface FeedSync {
  source: string;
  lastAttemptAt: string;
  lastSuccessAt?: string;
  status: SyncStatus;
  fetched: number;
}

export function getFeedSync(db: Db, source: string): FeedSync | undefined {
  const row = db.prepare("SELECT * FROM feed_sync WHERE source = ?").get(source) as Row | undefined;
  if (!row) return undefined;
  return {
    source: String(row.source),
    lastAttemptAt: String(row.last_attempt_at),
    ...(row.last_success_at ? { lastSuccessAt: String(row.last_success_at) } : {}),
    status: row.status === "error" ? "error" : "ok",
    fetched: Number(row.fetched ?? 0),
  };
}

export function recordFeedSync(
  db: Db,
  source: string,
  ok: boolean,
  fetched = 0,
  at = nowIso(),
): void {
  const status = ok ? "ok" : "error";
  db.prepare(`
    INSERT INTO feed_sync (source, last_attempt_at, last_success_at, status, fetched)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(source) DO UPDATE SET
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = CASE WHEN excluded.status = 'ok' THEN excluded.last_success_at ELSE feed_sync.last_success_at END,
      status = excluded.status,
      fetched = excluded.fetched
  `).run(source, at, ok ? at : null, status, fetched);
}

export interface CollectionBoard extends Board {
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  syncStatus?: SyncStatus;
  syncFetched: number;
  lastMatched: number;
}

export type CollectionSyncOptions = Pick<
  CollectionBoardOptions,
  "now" | "staleAfterMs" | "retryAfterMs"
>;

export interface CollectionBoardOptions extends CollectionSyncOptions {
  segments?: readonly string[];
  /** Limit to boards whose ATS source is enabled in the market. */
  sources?: readonly string[];
  now?: number;
  /** A board checked within this window is fresh and skipped. Default 30 min. */
  staleAfterMs?: number;
  /** A recently failed board waits this long before another attempt. Default 1 h. */
  retryAfterMs?: number;
  limit?: number;
}

export const DEFAULT_COLLECTION_STALE_MS = 30 * 60_000;
export const DEFAULT_COLLECTION_RETRY_MS = 60 * 60_000;

function parseStamp(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function syncIsDue(
  state: { status?: SyncStatus; lastAttemptAt?: string; lastSuccessAt?: string },
  now: number,
  staleAfterMs: number,
  retryAfterMs: number,
): boolean {
  const lastAttempt = parseStamp(state.lastAttemptAt);
  if (state.status === "error" && lastAttempt && now - lastAttempt < retryAfterMs) {
    return false;
  }
  if (!state.lastSuccessAt) return true;
  return now - parseStamp(state.lastSuccessAt) >= staleAfterMs;
}

function isBoardDue(board: CollectionBoard, now: number, staleAfterMs: number, retryAfterMs: number): boolean {
  return syncIsDue(
    {
      status: board.syncStatus,
      lastAttemptAt: board.lastAttemptAt,
      lastSuccessAt: board.lastSuccessAt,
    },
    now,
    staleAfterMs,
    retryAfterMs,
  );
}

/** Enabled feed sources whose checkpoint is due under the shared sync policy. */
export function dueFeedSources(
  db: Db,
  sources: readonly string[],
  options: CollectionSyncOptions = {},
): string[] {
  const now = options.now ?? Date.now();
  const staleAfterMs = Math.max(0, options.staleAfterMs ?? DEFAULT_COLLECTION_STALE_MS);
  const retryAfterMs = Math.max(0, options.retryAfterMs ?? DEFAULT_COLLECTION_RETRY_MS);
  return sources.filter((source) => {
    const sync = getFeedSync(db, source);
    return syncIsDue(
      {
        status: sync?.status,
        lastAttemptAt: sync?.lastAttemptAt,
        lastSuccessAt: sync?.lastSuccessAt,
      },
      now,
      staleAfterMs,
      retryAfterMs,
    );
  });
}

/**
 * One definition of the segment-mask selection rule for board readers: match
 * classified boards plus unclassified boards, or fall back to the whole set
 * when no classified board matches.
 */
function segmentBoardFilter(
  db: Db,
  segments: readonly string[],
  onlyEnabled = true,
  qualifier = "",
): { where: string; params: number[] } {
  const mask = segmentMaskFromIds(segments);
  if (!mask) return { where: "1 = 1", params: [] };
  const base = onlyEnabled ? "enabled = 1" : "1 = 1";
  const matched = db
    .prepare(
      `SELECT COUNT(*) AS n FROM boards
        WHERE ${base} AND segments_mask <> 0 AND (segments_mask & ?) <> 0`,
    )
    .get(mask) as Row;
  if (Number(matched.n ?? 0) === 0) return { where: "1 = 1", params: [] };
  const prefix = qualifier ? `${qualifier}.` : "";
  return {
    where: `(${prefix}segments_mask = 0 OR (${prefix}segments_mask & ?) <> 0)`,
    params: [mask],
  };
}

function eligibleCollectionBoards(
  db: Db,
  segments: readonly string[],
  sources?: readonly string[],
): CollectionBoard[] {
  const filter = segmentBoardFilter(db, segments, true, "boards");
  const columns = BOARD_COLUMNS.split(",")
    .map((column) => `boards.${column.trim()}`)
    .join(", ");
  const rows = db
    .prepare(
      `SELECT ${columns},
              s.last_attempt_at AS sync_attempt_at,
              s.last_success_at AS sync_success_at,
              s.status AS sync_status,
              s.fetched AS sync_fetched,
              (SELECT y.matched FROM board_yield y
                WHERE y.ats = boards.ats AND y.ident = boards.ident
                ORDER BY y.at DESC LIMIT 1) AS last_matched
         FROM boards
         LEFT JOIN board_sync s ON s.ats = boards.ats AND s.ident = boards.ident
        WHERE boards.enabled = 1 AND ${filter.where}`,
    )
    .all(...filter.params) as Row[];
  const allowed = sources ? new Set(sources) : null;
  const boards: CollectionBoard[] = rows
    .filter((row) => !allowed || allowed.has(String(row.ats)))
    .map((row) => ({
      ...rowToBoard(row),
      ...(row.sync_attempt_at ? { lastAttemptAt: String(row.sync_attempt_at) } : {}),
      ...(row.sync_success_at ? { lastSuccessAt: String(row.sync_success_at) } : {}),
      ...(row.sync_status
        ? { syncStatus: row.sync_status === "error" ? ("error" as const) : ("ok" as const) }
        : {}),
      syncFetched: Number(row.sync_fetched ?? 0),
      lastMatched: Number(row.last_matched ?? 0),
    }));
  return boards;
}

/**
 * Enabled boards due for collection, highest-signal first. Never-collected
 * boards come before stale ones, and recently failed boards wait out the retry
 * cooldown instead of blocking the queue.
 */
export function listBoardsForCollection(
  db: Db,
  options: CollectionBoardOptions = {},
): CollectionBoard[] {
  const now = options.now ?? Date.now();
  const staleAfterMs = Math.max(0, options.staleAfterMs ?? DEFAULT_COLLECTION_STALE_MS);
  const retryAfterMs = Math.max(0, options.retryAfterMs ?? DEFAULT_COLLECTION_RETRY_MS);
  const due = eligibleCollectionBoards(db, options.segments ?? [], options.sources).filter(
    (board) => isBoardDue(board, now, staleAfterMs, retryAfterMs),
  );
  due.sort((a, b) => {
    const aNever = !a.lastSuccessAt;
    const bNever = !b.lastSuccessAt;
    if (aNever !== bNever) return aNever ? -1 : 1;
    const aError = a.syncStatus === "error";
    const bError = b.syncStatus === "error";
    if (aError !== bError) return aError ? 1 : -1;
    const roles = (b.openRoles ?? -1) - (a.openRoles ?? -1);
    if (roles !== 0) return roles;
    const matched = b.lastMatched - a.lastMatched;
    if (matched !== 0) return matched;
    const success = parseStamp(a.lastSuccessAt) - parseStamp(b.lastSuccessAt);
    if (success !== 0) return success;
    const attempt = parseStamp(a.lastAttemptAt) - parseStamp(b.lastAttemptAt);
    if (attempt !== 0) return attempt;
    const name = a.name.localeCompare(b.name);
    if (name !== 0) return name;
    const ats = a.ats.localeCompare(b.ats);
    return ats !== 0 ? ats : a.ident.localeCompare(b.ident);
  });
  return options.limit === undefined ? due : due.slice(0, Math.max(0, options.limit));
}

export interface CollectionFreshness {
  total: number;
  fresh: number;
  stale: number;
  neverCollected: number;
  failed: number;
  due: number;
  lastSuccessAt: string | null;
}

export function collectionFreshness(
  db: Db,
  options: CollectionBoardOptions = {},
): CollectionFreshness {
  const now = options.now ?? Date.now();
  const staleAfterMs = Math.max(0, options.staleAfterMs ?? DEFAULT_COLLECTION_STALE_MS);
  const retryAfterMs = Math.max(0, options.retryAfterMs ?? DEFAULT_COLLECTION_RETRY_MS);
  const boards = eligibleCollectionBoards(db, options.segments ?? [], options.sources);
  let fresh = 0;
  let stale = 0;
  let neverCollected = 0;
  let failed = 0;
  let due = 0;
  let lastSuccessAt: string | null = null;
  for (const board of boards) {
    if (board.syncStatus === "error") failed++;
    if (board.lastSuccessAt) {
      const old = now - parseStamp(board.lastSuccessAt) >= staleAfterMs;
      if (old) stale++;
      else fresh++;
      if (!lastSuccessAt || parseStamp(board.lastSuccessAt) > parseStamp(lastSuccessAt)) {
        lastSuccessAt = board.lastSuccessAt;
      }
    } else {
      neverCollected++;
    }
    if (isBoardDue(board, now, staleAfterMs, retryAfterMs)) due++;
  }
  return {
    total: boards.length,
    fresh,
    stale,
    neverCollected,
    failed,
    due,
    lastSuccessAt,
  };
}

/** Small persisted facts that belong to neither config nor a run. */
export function getMeta(db: Db, key: string): string | undefined {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as Row | undefined;
  return row ? String(row.value) : undefined;
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

function rowToBoard(r: Row): Board {
  return {
    ats: String(r.ats),
    ident: String(r.ident),
    token: r.token ? String(r.token) : undefined,
    name: String(r.name),
    openRoles: r.open_roles === null ? undefined : Number(r.open_roles),
    verifiedAt: r.verified_at ? String(r.verified_at) : undefined,
    misses: Number(r.misses),
    enabled: Number(r.enabled) === 1,
    segments: parseJsonArray(String(r.segments ?? "[]")),
    segmentsMask: Number(r.segments_mask ?? 0),
  };
}

const BOARD_COLUMNS =
  "ats, ident, token, name, open_roles, verified_at, misses, enabled, segments, segments_mask";

export function listBoards(db: Db, onlyEnabled = true): Board[] {
  const rows = db
    .prepare(
      `SELECT ${BOARD_COLUMNS} FROM boards ${onlyEnabled ? "WHERE enabled = 1" : ""} ORDER BY open_roles DESC`,
    )
    .all() as Row[];
  return rows.map(rowToBoard);
}

/**
 * Read-optimized segment selection: one query with bitmask, falling back to
 * the whole directory when no classified board matches (same rule as
 * shared/segments.ts boardsForSegments).
 */
export function listBoardsForSegments(
  db: Db,
  segments: readonly string[],
  onlyEnabled = true,
): Board[] {
  const base = onlyEnabled ? "enabled = 1" : "1 = 1";
  const filter = segmentBoardFilter(db, segments, onlyEnabled);
  const rows = db
    .prepare(
      `SELECT ${BOARD_COLUMNS} FROM boards
       WHERE ${base} AND ${filter.where}
       ORDER BY open_roles DESC`,
    )
    .all(...filter.params) as Row[];
  return rows.map(rowToBoard);
}

/** Increment consecutive failures for one board and return the new count. */
export function incrementBoardMiss(db: Db, ats: string, ident: string): number {
  db.prepare("UPDATE boards SET misses = misses + 1 WHERE ats = ? AND ident = ?").run(ats, ident);
  const row = db.prepare("SELECT misses FROM boards WHERE ats = ? AND ident = ?").get(ats, ident) as
    | Row
    | undefined;
  return row ? Number(row.misses ?? 0) : 0;
}

function rowToJob(r: Row): Job {
  return {
    id: String(r.id),
    source: String(r.source),
    company: String(r.company),
    title: String(r.title),
    url: String(r.url),
    locations: parseJsonArray(String(r.locations)),
    remote: Number(r.remote) === 1,
    description: String(r.description ?? ""),
    postedAt: r.posted_at ? String(r.posted_at) : undefined,
    comp: r.comp ? (JSON.parse(String(r.comp)) as Job["comp"]) : undefined,
    lang: String(r.lang ?? "und") as Lang,
    country: String(r.country ?? ""),
  };
}

function parseJsonArray(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** How many individual rejected postings per reason are kept for samples. */
export const MAX_REJECT_SAMPLES_PER_REASON = 200;

function managerLikeTitle(title: string | undefined): boolean {
  if (!title) return false;
  const lower = title.toLowerCase();
  return ["manager", "lead", "director", "head ", "vp", "chief"].some((part) =>
    lower.includes(part),
  );
}

export function recordRejects(
  db: Db,
  rejects: { jobId: string; track: string; reason: string; title?: string }[],
): void {
  if (!rejects.length) return;
  const at = nowIso();
  const counts = new Map<string, number>();
  const rowsByReason = new Map<string, typeof rejects>();
  for (const r of rejects) {
    counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
    const list = rowsByReason.get(r.reason) ?? [];
    list.push(r);
    rowsByReason.set(r.reason, list);
  }
  const insert = db.prepare(
    "INSERT OR REPLACE INTO rejects (job_id, track, reason, at) VALUES (?, ?, ?, ?)",
  );
  const upsertStats = db.prepare(
    `INSERT INTO reject_stats (reason, n) VALUES (?, ?)
     ON CONFLICT(reason) DO UPDATE SET n = n + excluded.n`,
  );
  const existing = db.prepare("SELECT COUNT(*) AS n FROM rejects WHERE reason = ?");
  db.exec("BEGIN");
  try {
    for (const [reason, n] of counts) upsertStats.run(reason, n);
    for (const [reason, rows] of rowsByReason) {
      const current = Number((existing.get(reason) as Row | undefined)?.n ?? 0);
      const room = MAX_REJECT_SAMPLES_PER_REASON - current;
      if (room <= 0) continue;
      // Keep useful sample titles first: rejectTitles() looks for
      // management-flavoured titles, and alphabetical samples are noise.
      const ordered = rows.some((r) => r.title !== undefined)
        ? [...rows].sort(
            (a, b) => Number(managerLikeTitle(b.title)) - Number(managerLikeTitle(a.title)),
          )
        : rows;
      for (const r of ordered.slice(0, room)) insert.run(r.jobId, r.track, r.reason, at);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Replace exact reject counts and keep only useful management-title samples. */
export function replaceRejects(
  db: Db,
  rejects: { jobId: string; track: string; reason: string; title?: string }[],
): void {
  const counts = new Map<string, number>();
  const managerRows = new Map<string, typeof rejects>();
  for (const r of rejects) {
    counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
    if (!managerLikeTitle(r.title)) continue;
    const list = managerRows.get(r.reason) ?? [];
    list.push(r);
    managerRows.set(r.reason, list);
  }
  const at = nowIso();
  const insertStats = db.prepare("INSERT INTO reject_stats (reason, n) VALUES (?, ?)");
  const insert = db.prepare(
    "INSERT OR IGNORE INTO rejects (job_id, track, reason, at) VALUES (?, ?, ?, ?)",
  );
  const existing = db.prepare("SELECT job_id FROM rejects WHERE reason = ?");
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM reject_stats");
    for (const [reason, n] of counts) insertStats.run(reason, n);
    for (const [reason, rows] of managerRows) {
      const present = new Set(
        (existing.all(reason) as Row[]).map((row) => String(row.job_id)),
      );
      let room = MAX_REJECT_SAMPLES_PER_REASON - present.size;
      if (room <= 0) continue;
      for (const r of rows) {
        if (present.has(r.jobId)) continue;
        insert.run(r.jobId, r.track, r.reason, at);
        present.add(r.jobId);
        room--;
        if (room <= 0) break;
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function saveScores(
  db: Db,
  scores: Score[],
  model: string,
  pHash: string,
  provenance: {
    variant: "baseline" | "learned";
    learningAt?: string;
    version?: string;
  } = { variant: "baseline" },
): void {  if (!scores.length) return;
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO scores
      (job_id, track, score, reasons, flags, model, profile_hash, scored_at,
       variant, learning_at, learning_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const at = nowIso();
  db.exec("BEGIN");
  try {
    for (const s of scores) {
      stmt.run(
        s.jobId,
        s.track,
        s.score,
        JSON.stringify(s.reasons),
        JSON.stringify(s.flags),
        model,
        pHash,
        at,
        provenance.variant,
        provenance.learningAt ?? null,
        provenance.version ?? null,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Remove stored scores and bounded reject samples before a full rescore. */
export function clearScores(db: Db): void {
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM scores");
    db.exec("DELETE FROM rejects");
    db.exec("DELETE FROM reject_stats");
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * A posting that no longer passes a track's filters must not keep a score for
 * that track. Without this, tightening a filter leaves its old verdicts on the
 * digest until the posting expires.
 */
export function dropScores(db: Db, pairs: { jobId: string; track: string }[]): void {
  if (!pairs.length) return;
  const stmt = db.prepare("DELETE FROM scores WHERE job_id = ? AND track = ?");
  db.exec("BEGIN");
  try {
    for (const p of pairs) stmt.run(p.jobId, p.track);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** How many scored postings meet a threshold, ignoring the display limit. */
export function countScored(
  db: Db,
  minScore: number,
  query = "",
  remote = false,
  eligible?: (job: Job) => boolean,
): number {
  const search = `%${query.trim().toLowerCase()}%`;
  if (eligible) {
    const rows = db
      .prepare(
        `SELECT j.* FROM job_best jb
         JOIN jobs j ON j.id = jb.job_id
         LEFT JOIN decisions d ON d.job_id = jb.job_id
         WHERE jb.score >= ? AND d.job_id IS NULL AND jb.active = 1
           AND (? = '%%' OR jb.title_lower LIKE ? OR jb.company_lower LIKE ?)
           AND (? = 0 OR jb.remote = 1)`,
      )
      .all(minScore, search, search, search, remote ? 1 : 0) as Row[];
    return rows.map(rowToJob).filter(eligible).length;
  }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM job_best jb
       LEFT JOIN decisions d ON d.job_id = jb.job_id
       WHERE jb.score >= ? AND d.job_id IS NULL AND jb.active = 1
         AND (? = '%%' OR jb.title_lower LIKE ? OR jb.company_lower LIKE ?)
         AND (? = 0 OR jb.remote = 1)`,
    )
    .get(minScore, search, search, search, remote ? 1 : 0) as Row;
  return Number(row.n);
}

export function saveShadowScores(
  db: Db,
  scores: Score[],
  model: string,
  version?: string,
): void {
  if (!scores.length) return;
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO shadow_scores (job_id, track, score, model, version, at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const at = nowIso();
  db.exec("BEGIN");
  try {
    for (const s of scores) stmt.run(s.jobId, s.track, s.score, model, version ?? null, at);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export interface Constraint {
  id: string;
  kind: string;
  value?: string;
  note: string;
  jobId?: string;
  status: "proposed" | "confirmed" | "rejected";
  at: string;
}

/** Adds what is not already known, in either direction. Returns the new count. */
export function proposeConstraints(
  db: Db,
  items: { kind: string; value?: string; note: string; jobId?: string }[],
): number {
  if (!items.length) return 0;
  const known = new Set(
    (db.prepare("SELECT kind, value FROM learning_constraints").all() as Row[]).map(
      (r) => (r.value ? `${r.kind}:${r.value}` : String(r.kind)),
    ),
  );
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO learning_constraints (id, kind, value, note, job_id, status, at) VALUES (?,?,?,?,?, 'proposed', ?)",
  );
  const at = nowIso();
  let added = 0;
  db.exec("BEGIN");
  try {
    for (const item of items) {
      const key = item.value ? `${item.kind}:${item.value}` : item.kind;
      if (known.has(key)) continue;
      known.add(key);
      stmt.run(key, item.kind, item.value ?? null, item.note, item.jobId ?? null, at);
      added++;
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return added;
}

export function listConstraints(db: Db, status?: Constraint["status"]): Constraint[] {
  const rows = (
    status
      ? db.prepare("SELECT * FROM learning_constraints WHERE status = ? ORDER BY at").all(status)
      : db.prepare("SELECT * FROM learning_constraints ORDER BY at").all()
  ) as Row[];
  return rows.map((r) => ({
    id: String(r.id),
    kind: String(r.kind),
    value: r.value ? String(r.value) : undefined,
    note: String(r.note),
    jobId: r.job_id ? String(r.job_id) : undefined,
    status: String(r.status) as Constraint["status"],
    at: String(r.at),
  }));
}

export function setConstraintStatus(db: Db, id: string, status: Constraint["status"]): boolean {
  const res = db
    .prepare("UPDATE learning_constraints SET status = ? WHERE id = ?")
    .run(status, id);
  return Number(res.changes) > 0;
}

/** Proposed constraint ids attached to the given decisions. */
export function proposedConstraintIdsForJobs(db: Db, jobIds: readonly string[]): string[] {
  if (!jobIds.length) return [];
  const rows = db
    .prepare(
      `SELECT id FROM learning_constraints
       WHERE status = 'proposed' AND job_id IN (${jobIds.map(() => "?").join(", ")})`,
    )
    .all(...jobIds) as Row[];
  return rows.map((row) => String(row.id));
}

export function allProposedConstraintIds(db: Db): string[] {
  const rows = db
    .prepare("SELECT id FROM learning_constraints WHERE status = 'proposed'")
    .all() as Row[];
  return rows.map((row) => String(row.id));
}

/**
 * Postings scored both ways **under the given rules**. Pairs from another rule
 * set are a different measurement and are deliberately excluded.
 */
export function shadowPairs(
  db: Db,
  version: string,
): { jobId: string; track: string; learned: number; baseline: number }[] {
  return (
    db
      .prepare(
        `SELECT s.job_id AS jobId, s.track AS track, s.score AS learned, b.score AS baseline
         FROM scores s
         JOIN shadow_scores b ON b.job_id = s.job_id AND b.track = s.track
         WHERE s.learning_version = ? AND b.version = ?`,
      )
      .all(version, version) as Row[]
  ).map((r) => ({
    jobId: String(r.jobId),
    track: String(r.track),
    learned: Number(r.learned),
    baseline: Number(r.baseline),
  }));
}

/**
 * Pairs that exist but were produced under different learning rules. They are
 * not comparable, so they are counted rather than compared.
 */
/** Postings that already have a baseline twin under these rules. */
export function shadowedJobIds(db: Db, version: string): string[] {
  return (
    db.prepare("SELECT job_id FROM shadow_scores WHERE version = ?").all(version) as Row[]
  ).map((r) => String(r.job_id));
}

export function staleShadowPairs(db: Db, version: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM scores s
       JOIN shadow_scores b ON b.job_id = s.job_id AND b.track = s.track
       WHERE s.learning_version IS NOT ? OR b.version IS NOT ?`,
    )
    .get(version, version) as Row;
  return Number(row.n ?? 0);
}

export interface LearningRun {
  id: string;
  at: string;
  labels: number;
  version: string;
  payload: string;
}

export function recordLearningRun(
  db: Db,
  run: { labels: number; version: string; payload: string },
): void {
  const at = nowIso();
  db.prepare(
    "INSERT INTO learning_runs (id, at, labels, version, payload) VALUES (?, ?, ?, ?, ?)",
  ).run(randomUUID(), at, run.labels, run.version, run.payload);
}

export interface RunRecord {
  id: string;
  started: string;
  finished?: string;
  scored: number;
  costUsd: number;
  errors: { source: string; message: string }[];
}

/** The last runs, newest first, for `health` and for a human reading the log. */
export function runHistory(db: Db, limit = 5): RunRecord[] {
  return (
    db
      .prepare(
        `SELECT id, started, finished, scored, cost_usd, errors FROM runs
         ORDER BY started DESC LIMIT ?`,
      )
      .all(limit) as Row[]
  ).map((r) => {
    let errors: { source: string; message: string }[] = [];
    try {
      const parsed = JSON.parse(String(r.errors ?? "[]"));
      if (Array.isArray(parsed)) errors = parsed.map((e) => ({ source: String(e.source), message: String(e.message) }));
    } catch {
      /* an unreadable error column is itself an error, reported as empty */
    }
    return {
      id: String(r.id),
      started: String(r.started),
      finished: r.finished ? String(r.finished) : undefined,
      scored: Number(r.scored),
      costUsd: Number(r.cost_usd),
      errors,
    };
  });
}

export interface AgentMetrics {
  matchesLast7: number;
  spendLast30Usd: number;
  lastDiscoveryAt: string | null;
}

/** Raw counters for the agent planner; policy thresholds and windows are passed in. */
export function agentMetrics(
  db: Db,
  options: { threshold: number; sinceWeek: string; sinceMonth: string },
): AgentMetrics {
  const matches = db
    .prepare(
      `SELECT COUNT(*) AS n FROM scores s
       LEFT JOIN decisions d ON d.job_id = s.job_id
       WHERE s.score >= ? AND s.scored_at >= ? AND d.job_id IS NULL`,
    )
    .get(options.threshold, options.sinceWeek) as { n: number };
  const spend = db
    .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS v FROM runs WHERE started >= ?")
    .get(options.sinceMonth) as { v: number };
  const discovery = db
    .prepare("SELECT MAX(at) AS at FROM discovery_attempts")
    .get() as { at: string | null };
  return {
    matchesLast7: Number(matches.n ?? 0),
    spendLast30Usd: Number(spend.v ?? 0),
    lastDiscoveryAt: discovery.at ? String(discovery.at) : null,
  };
}

export interface EvalRow {
  jobId: string;
  track: string;
  score: number;
  label: string;
}

/** Scored postings with decisions for the selected tracks, ranked per track. */
export function evalRows(db: Db, tracks: readonly string[]): EvalRow[] {
  if (!tracks.length) return [];
  return (
    db
      .prepare(
        `SELECT d.job_id AS jobId, s.track, s.score, d.label
         FROM scores s JOIN decisions d ON d.job_id = s.job_id
         WHERE s.track IN (${tracks.map(() => "?").join(", ")})
         ORDER BY s.track, s.score DESC`,
      )
      .all(...tracks) as Row[]
  ).map((row) => ({
    jobId: String(row.jobId),
    track: String(row.track),
    score: Number(row.score),
    label: String(row.label),
  }));
}

export interface LanguageScoreStats {
  lang: string;
  n: number;
  avg: number;
}

/** Score averages by posting language for diagnostics; tracks are passed in. */
export function languageScoreStats(db: Db, tracks: readonly string[]): LanguageScoreStats[] {
  if (!tracks.length) return [];
  return (
    db
      .prepare(
        `SELECT j.lang, COUNT(*) AS n, ROUND(AVG(s.score), 1) AS avg
         FROM scores s JOIN jobs j ON j.id = s.job_id
         WHERE s.track IN (${tracks.map(() => "?").join(", ")})
         GROUP BY j.lang ORDER BY n DESC`,
      )
      .all(...tracks) as Row[]
  ).map((row) => ({
    lang: String(row.lang),
    n: Number(row.n),
    avg: Number(row.avg),
  }));
}

export function learningRuns(db: Db, limit = 20): LearningRun[] {
  return (
    db
      .prepare("SELECT * FROM learning_runs ORDER BY at DESC LIMIT ?")
      .all(limit) as Row[]
  ).map((r) => ({
    id: String(r.id),
    at: String(r.at),
    labels: Number(r.labels),
    version: String(r.version),
    payload: String(r.payload),
  }));
}

export interface LearningRow {
  label: string;
  jobId: string;
  track: string;
  score: number;
  reasons: string;
  title: string;
  company: string;
  description: string;
}

/** Decided postings joined with their scores and text for learning derivation. */
export function learningRows(db: Db): LearningRow[] {
  return (
    db
      .prepare(
        `SELECT d.label AS label, d.job_id AS jobId, s.track AS track, s.score AS score,
                s.reasons AS reasons, j.title AS title, j.company AS company,
                j.description AS description
         FROM decisions d
         JOIN scores s ON s.job_id = d.job_id
         JOIN jobs j ON j.id = d.job_id`,
      )
      .all() as Row[]
  ).map((row) => ({
    label: String(row.label),
    jobId: String(row.jobId),
    track: String(row.track),
    score: Number(row.score),
    reasons: String(row.reasons ?? "[]"),
    title: String(row.title),
    company: String(row.company),
    description: String(row.description ?? ""),
  }));
}

export interface BackupSignatureData {
  decisions: { n: number; t: string };
  constraints: { id: string; status: string }[];
}

/** Raw irreplaceable-data state used to decide whether a backup is needed. */
export function backupSignatureData(db: Db): BackupSignatureData {
  const decisions = db
    .prepare("SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS t FROM decisions")
    .get() as { n: number; t: string };
  const constraints = db
    .prepare("SELECT id, status FROM learning_constraints ORDER BY id")
    .all() as { id: string; status: string }[];
  return { decisions: { n: Number(decisions.n), t: String(decisions.t) }, constraints };
}

/** Consistent single-file snapshot; paths are escaped by the storage layer. */
export function vacuumDatabaseInto(db: Db, file: string): void {
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
}

export interface YieldRow {
  ats: string;
  ident: string;
  name: string;
  fetched: number;
  eligible: number;
  matched: number;
}

export interface BoardKey {
  ats: string;
  ident: string;
}

/** Recent per-run fetch counts for one board, newest first. */
export function boardFetchHistory(db: Db, ats: string, ident: string, limit: number): number[] {
  const rows = db
    .prepare(
      `SELECT fetched FROM board_yield
        WHERE ats = ? AND ident = ?
        ORDER BY at DESC
        LIMIT ?`,
    )
    .all(ats, ident, Math.max(0, limit)) as { fetched: number }[];
  return rows.map((row) => Number(row.fetched));
}

/** Enable or disable an explicit set of boards in one transaction. */
export function setBoardsEnabled(
  db: Db,
  keys: readonly BoardKey[],
  enabled: boolean,
): number {
  if (!keys.length) return 0;
  const stmt = db.prepare("UPDATE boards SET enabled = ? WHERE ats = ? AND ident = ?");
  let changed = 0;
  db.exec("BEGIN");
  try {
    for (const key of keys) changed += Number(stmt.run(enabled ? 1 : 0, key.ats, key.ident).changes);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return changed;
}

/** Disabled boards that still have postings stored, for explicit revival policy. */
export function disabledBoardsWithPostings(db: Db): BoardKey[] {
  const rows = db
    .prepare(
      `SELECT b.ats AS ats, b.ident AS ident
         FROM boards b
        WHERE b.enabled = 0
          AND EXISTS (
            SELECT 1 FROM jobs j
             WHERE j.source = b.ats AND lower(j.company) = lower(b.name)
          )`,
    )
    .all() as Row[];
  return rows.map((row) => ({ ats: String(row.ats), ident: String(row.ident) }));
}

export interface BoardYieldCandidate {
  ats: string;
  ident: string;
  name: string;
  enabled: boolean;
  fetched: number;
  eligible: number;
  matched: number;
  /** Prior fetch counts, newest first, excluding the row about to be written. */
  previousFetches: number[];
}

export interface BoardYieldCandidateOptions {
  runStart: string;
  threshold: number;
  keep: number;
  /** Counts from this run's collected postings, keyed by source + company. */
  fetched?: Readonly<Record<string, number>>;
}

/** Gather all raw inputs for one yield recording without applying retirement policy. */
export function collectBoardYieldCandidates(
  db: Db,
  options: BoardYieldCandidateOptions,
): BoardYieldCandidate[] {
  const boards = listBoards(db, false);
  if (!boards.length) return [];

  const fetchedStmt = db.prepare(
    "SELECT COUNT(*) AS n FROM jobs WHERE source = ? AND company = ? AND last_seen >= ?",
  );
  const scoreRows = db
    .prepare(
      `SELECT j.source AS source, lower(trim(j.company)) AS company,
              COUNT(DISTINCT s.job_id) AS eligible,
              COUNT(DISTINCT CASE WHEN s.score >= ? THEN s.job_id END) AS matched
       FROM scores s JOIN jobs j ON j.id = s.job_id
       GROUP BY j.source, lower(trim(j.company))`,
    )
    .all(options.threshold) as Row[];
  const scoresByKey = new Map<string, { eligible: number; matched: number }>();
  for (const row of scoreRows) {
    scoresByKey.set(`${String(row.source)}\u0000${String(row.company)}`, {
      eligible: Number(row.eligible),
      matched: Number(row.matched),
    });
  }
  const historyRows = db
    .prepare(
      `SELECT ats, ident, fetched FROM (
         SELECT ats, ident, fetched,
                ROW_NUMBER() OVER (PARTITION BY ats, ident ORDER BY at DESC) AS rn
         FROM board_yield
       ) WHERE rn <= ?`,
    )
    .all(Math.max(0, options.keep - 1)) as Row[];
  const historyByBoard = new Map<string, number[]>();
  for (const row of historyRows) {
    const key = `${String(row.ats)}\u0000${String(row.ident)}`;
    const list = historyByBoard.get(key) ?? [];
    list.push(Number(row.fetched));
    historyByBoard.set(key, list);
  }

  return boards.map((board) => {
    const boardKey = `${board.ats}\u0000${board.name.trim().toLowerCase()}`;
    const fetched = options.fetched
      ? options.fetched[boardKey] ?? 0
      : Number(
          (fetchedStmt.get(board.ats, board.name, options.runStart) as { n: number }).n ?? 0,
        );
    const score = scoresByKey.get(boardKey);
    return {
      ats: board.ats,
      ident: board.ident,
      name: board.name,
      enabled: board.enabled,
      fetched,
      eligible: score?.eligible ?? 0,
      matched: score?.matched ?? 0,
      previousFetches: historyByBoard.get(`${board.ats}\u0000${board.ident}`) ?? [],
    };
  });
}

/** Persist yield rows and explicit board disables atomically. */
export function writeBoardYield(
  db: Db,
  at: string,
  rows: readonly YieldRow[],
  disable: readonly BoardKey[],
): void {
  const insert = db.prepare(
    "INSERT OR REPLACE INTO board_yield (ats, ident, at, fetched, eligible, matched) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const retire = db.prepare("UPDATE boards SET enabled = 0 WHERE ats = ? AND ident = ?");
  db.exec("BEGIN");
  try {
    for (const row of rows) {
      insert.run(row.ats, row.ident, at, row.fetched, row.eligible, row.matched);
    }
    for (const key of disable) retire.run(key.ats, key.ident);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function recordPolicyRun(
  db: Db,
  entry: { version: string; plan: string; result?: string; runId?: string },
): string {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO policy_runs (id, at, version, plan, result, run_id) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, nowIso(), entry.version, entry.plan, entry.result ?? null, entry.runId ?? null);
  return id;
}

export interface PolicyRecord {
  id: string;
  at: string;
  version: string;
  plan: string;
  result?: string;
  runId?: string;
}

export interface LearningResetResult {
  shadowScores: number;
  learningRuns: number;
  proposedConstraints: number;
}

/** Forget shadow scores, learning runs and unconfirmed proposals; keep labels. */
export function resetLearningData(db: Db): LearningResetResult {
  db.exec("BEGIN");
  try {
    const shadowScores = Number(db.prepare("DELETE FROM shadow_scores").run().changes);
    const learningRuns = Number(db.prepare("DELETE FROM learning_runs").run().changes);
    const proposedConstraints = Number(
      db.prepare("DELETE FROM learning_constraints WHERE status = 'proposed'").run().changes,
    );
    db.exec("COMMIT");
    return { shadowScores, learningRuns, proposedConstraints };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Forgets the agent's own state; labels, scores and jobs survive. */
export function resetAgentState(db: Db): { policies: number; yields: number } {
  let policies = 0;
  let yields = 0;
  db.exec("BEGIN");
  try {
    policies = Number(db.prepare("DELETE FROM policy_runs").run().changes);
    yields = Number(db.prepare("DELETE FROM board_yield").run().changes);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { policies, yields };
}

export function policyHistory(db: Db, limit = 10): PolicyRecord[] {
  return (
    db
      .prepare("SELECT * FROM policy_runs ORDER BY at DESC LIMIT ?")
      .all(limit) as Row[]
  ).map((r) => ({
    id: String(r.id),
    at: String(r.at),
    version: String(r.version),
    plan: String(r.plan),
    result: r.result ? String(r.result) : undefined,
    runId: r.run_id ? String(r.run_id) : undefined,
  }));
}

export function latestBoardYield(db: Db): YieldRow[] {
  return (
    db
      .prepare(
        `SELECT y.*, b.name FROM board_yield y JOIN boards b ON b.ats = y.ats AND b.ident = y.ident
         WHERE y.at = (SELECT MAX(at) FROM board_yield)`,
      )
      .all() as Row[]
  ).map((r) => ({
    ats: String(r.ats),
    ident: String(r.ident),
    name: String(r.name),
    fetched: Number(r.fetched),
    eligible: Number(r.eligible),
    matched: Number(r.matched),
  }));
}

export function attemptedNames(db: Db, since?: string): Set<string> {
  const rows = (since
    ? db.prepare("SELECT name FROM discovery_attempts WHERE at >= ?").all(since)
    : db.prepare("SELECT name FROM discovery_attempts").all()) as Row[];
  return new Set(rows.map((r) => String(r.name)));
}

export function recordAttempts(db: Db, names: string[], outcome = "probed"): number {
  if (!names.length) return 0;
  const stmt = db.prepare(
    `INSERT INTO discovery_attempts (name, at, outcome) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET at = excluded.at, outcome = excluded.outcome`,
  );
  const at = nowIso();
  db.exec("BEGIN");
  try {
    for (const name of names) stmt.run(name, at, outcome);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return names.length;
}

export interface JobListOptions {
  minScore: number;
  limit: number;
  query?: string;
  remote?: boolean;
  /** Display-level eligibility, applied before the limit and the count. */
  eligible?: (job: Job) => boolean;
}

export function topScored(db: Db, options: JobListOptions): ScoredJob[] {
  const search = `%${(options.query ?? "").trim().toLowerCase()}%`;
  const rows = db
    .prepare(
      `SELECT jb.track, jb.score, s.reasons, s.flags, j.*
       FROM job_best jb
       JOIN jobs j ON j.id = jb.job_id
       JOIN scores s ON s.job_id = jb.job_id AND s.track = jb.track
       LEFT JOIN decisions d ON d.job_id = jb.job_id
       WHERE jb.score >= ? AND d.job_id IS NULL AND jb.active = 1
         AND (? = '%%' OR jb.title_lower LIKE ? OR jb.company_lower LIKE ?)
         AND (? = 0 OR jb.remote = 1)
       ORDER BY jb.score DESC, jb.job_id
       LIMIT ?`,
    )
    .all(
      options.minScore,
      search,
      search,
      search,
      options.remote ? 1 : 0,
      options.eligible ? -1 : options.limit,
    ) as Row[];
  const jobs = rows.map((r) => ({
    ...rowToJob(r),
    track: String(r.track),
    score: Number(r.score),
    reasons: parseJsonArray(String(r.reasons)),
    flags: parseJsonArray(String(r.flags)),
  }));
  if (!options.eligible) return jobs;
  return jobs.filter((job) => options.eligible!(job)).slice(0, options.limit);
}

export function getJob(db: Db, id: string): Job | undefined {
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Row | undefined;
  return row ? rowToJob(row) : undefined;
}

export function findJobByPrefix(db: Db, prefix: string): Job | undefined {
  const row = db
    .prepare("SELECT * FROM jobs WHERE id LIKE ? LIMIT 2")
    .all(prefix + "%") as Row[];
  return row.length === 1 ? rowToJob(row[0]) : undefined;
}

export { isStage, STAGES };
export type { Stage };

export type DecisionAction = "set" | "cleared";

function logDecision(
  db: Db,
  jobId: string,
  entry: { label?: string; note?: string; action: DecisionAction },
): void {
  db.prepare(
    "INSERT INTO decision_log (job_id, label, note, action, at) VALUES (?, ?, ?, ?, ?)",
  ).run(jobId, entry.label ?? null, entry.note ?? null, entry.action, nowIso());
}

function inTransaction<T>(db: Db, work: () => T): T {
  db.exec("BEGIN");
  try {
    const out = work();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Delete exactly the constraint ids the caller chose to withdraw. */
function deleteConstraintIds(db: Db, ids: readonly string[]): number {
  if (!ids.length) return 0;
  const stmt = db.prepare("DELETE FROM learning_constraints WHERE id = ?");
  let removed = 0;
  for (const id of ids) removed += Number(stmt.run(id).changes);
  return removed;
}

export function recordDecision(db: Db, jobId: string, label: string, note?: string): void {
  const now = nowIso();
  inTransaction(db, () => {
    db.prepare(
      `INSERT INTO decisions (job_id, label, note, at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET label = excluded.label,
         note = COALESCE(excluded.note, decisions.note),
         updated_at = excluded.updated_at`,
    ).run(jobId, label, note ?? null, now, now);
    logDecision(db, jobId, { label, note, action: "set" });
  });
}

/** Counts per stage, in pipeline order, for the funnel report. */
export function funnelCounts(db: Db): { stage: string; n: number }[] {
  const rows = db
    .prepare("SELECT label AS stage, COUNT(*) AS n FROM decisions GROUP BY label")
    .all() as Row[];
  const byStage = new Map(rows.map((r) => [String(r.stage), Number(r.n)]));
  return STAGES.map((stage) => ({ stage, n: byStage.get(stage) ?? 0 })).filter((r) => r.n > 0);
}

/** Forgets a decision; optional constraint ids are withdrawn explicitly by the caller. */
export function clearDecision(
  db: Db,
  jobId: string,
  options: { withdrawConstraintIds?: readonly string[] } = {},
): boolean {
  return inTransaction(db, () => {
    const previous = db
      .prepare("SELECT label, note FROM decisions WHERE job_id = ?")
      .get(jobId) as Row | undefined;
    if (!previous) return false;
    db.prepare("DELETE FROM decisions WHERE job_id = ?").run(jobId);
    logDecision(db, jobId, {
      label: String(previous.label),
      note: previous.note ? String(previous.note) : undefined,
      action: "cleared",
    });
    deleteConstraintIds(db, options.withdrawConstraintIds ?? []);
    return true;
  });
}

/**
 * Clears every decision, keeping the log. Used by "restore all", which is
 * destructive on purpose: the labels are the eval set, and the caller must
 * confirm it first.
 */
export function clearAllDecisions(
  db: Db,
  options: { withdrawConstraintIds?: readonly string[] } = {},
): number {
  const rows = db.prepare("SELECT job_id, label, note FROM decisions").all() as Row[];
  if (!rows.length) {
    const withdrawConstraintIds = options.withdrawConstraintIds ?? [];
    if (withdrawConstraintIds.length) {
      inTransaction(db, () => deleteConstraintIds(db, withdrawConstraintIds));
    }
    return 0;
  }

  const at = nowIso();
  const log = db.prepare(
    "INSERT INTO decision_log (job_id, label, note, action, at) VALUES (?, ?, ?, 'cleared', ?)",
  );
  inTransaction(db, () => {
    for (const row of rows) {
      log.run(
        String(row.job_id),
        String(row.label),
        row.note ? String(row.note) : null,
        at,
      );
    }
    db.prepare("DELETE FROM decisions").run();
    deleteConstraintIds(db, options.withdrawConstraintIds ?? []);
  });
  return rows.length;
}

/** Every change ever made to a decision, newest first. */
export function decisionHistory(
  db: Db,
  limit = 50,
): { jobId: string; label?: string; note?: string; action: DecisionAction; at: string }[] {
  return (
    db
      .prepare("SELECT * FROM decision_log ORDER BY at DESC, id DESC LIMIT ?")
      .all(limit) as Row[]
  ).map((r) => ({
    jobId: String(r.job_id),
    label: r.label ? String(r.label) : undefined,
    note: r.note ? String(r.note) : undefined,
    action: String(r.action) as DecisionAction,
    at: String(r.at),
  }));
}

/** Everything the user has labelled, newest first, for the manage list. */
export function listDecisions(
  db: Db,
): { jobId: string; label: string; company: string; title: string; at: string }[] {
  return (
    db
      .prepare(
        `SELECT d.job_id AS jobId, d.label AS label, d.at AS at,
                j.company AS company, j.title AS title
         FROM decisions d LEFT JOIN jobs j ON j.id = d.job_id
         ORDER BY d.at DESC`,
      )
      .all() as Row[]
  ).map((r) => ({
    jobId: String(r.jobId),
    label: String(r.label),
    company: r.company ? String(r.company) : "",
    title: r.title ? String(r.title) : "",
    at: String(r.at),
  }));
}

export function decisions(
  db: Db,
): { jobId: string; label: string; note?: string; at: string; updatedAt: string }[] {
  return (
    db.prepare("SELECT job_id, label, note, at, updated_at FROM decisions").all() as Row[]
  ).map((r) => ({
    jobId: String(r.job_id),
    label: String(r.label),
    note: r.note ? String(r.note) : undefined,
    at: String(r.at),
    // A stage moved today is a decision made today, even for the holdout.
    updatedAt: r.updated_at ? String(r.updated_at) : String(r.at),
  }));
}

export function startRun(db: Db): string {
  const id = nowIso().replace(/[:.]/g, "-");
  db.prepare("INSERT INTO runs (id, started) VALUES (?, ?)").run(id, nowIso());
  return id;
}

export function finishRun(
  db: Db,
  id: string,
  stats: {
    collected?: number;
    newJobs?: number;
    filtered?: number;
    scored?: number;
    tokensIn?: number;
    tokensOut?: number;
    costUsd?: number;
    errors?: SourceError[];
  },
): void {
  db.prepare(
    `UPDATE runs SET finished = ?, collected = ?, new_jobs = ?, filtered = ?, scored = ?,
     tokens_in = ?, tokens_out = ?, cost_usd = ?, errors = ? WHERE id = ?`,
  ).run(
    nowIso(),
    stats.collected ?? 0,
    stats.newJobs ?? 0,
    stats.filtered ?? 0,
    stats.scored ?? 0,
    stats.tokensIn ?? 0,
    stats.tokensOut ?? 0,
    stats.costUsd ?? 0,
    stats.errors?.length ? JSON.stringify(stats.errors) : null,
    id,
  );
}

export function stats(db: Db): {
  jobs: number;
  active: number;
  scored: number;
  decisions: number;
  rejects: number;
} {
  const one = (sql: string) => Number((db.prepare(sql).get() as Row).n);
  return {
    jobs: one("SELECT COUNT(*) AS n FROM jobs"),
    active: one("SELECT COUNT(*) AS n FROM jobs WHERE active = 1"),
    scored: one("SELECT COUNT(*) AS n FROM scores"),
    decisions: one("SELECT COUNT(*) AS n FROM decisions"),
    rejects: one("SELECT COUNT(*) AS n FROM rejects"),
  };
}

export function rejectSummary(db: Db, limit = 20): { reason: string; n: number }[] {
  const stats = db
    .prepare("SELECT reason, n FROM reject_stats ORDER BY n DESC, reason LIMIT ?")
    .all(limit) as Row[];
  if (stats.length) {
    return stats.map((r) => ({ reason: String(r.reason), n: Number(r.n) }));
  }
  // Legacy databases before reject_stats: read the full rejects table once.
  return (
    db
      .prepare(
        `SELECT reason, COUNT(*) AS n FROM rejects GROUP BY reason ORDER BY n DESC LIMIT ?`,
      )
      .all(limit) as Row[]
  ).map((r) => ({ reason: String(r.reason), n: Number(r.n) }));
}

/**
 * Management-flavoured titles that the title filter dropped. A random sample is
 * useless: alphabetically the first twelve are recruiters and artists.
 */
export function rejectTitles(db: Db, reason: string, limit = 12): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT r.track AS track, j.title AS title
         FROM rejects r JOIN jobs j ON j.id = r.job_id
         WHERE r.reason = ?
           AND NOT EXISTS (SELECT 1 FROM scores s WHERE s.job_id = j.id)
           AND (
             lower(j.title) LIKE '%manager%' OR lower(j.title) LIKE '%lead%' OR
             lower(j.title) LIKE '%director%' OR lower(j.title) LIKE '%head %' OR
             lower(j.title) LIKE '%vp%' OR lower(j.title) LIKE '%chief%'
           )
         ORDER BY r.track, j.title
         LIMIT ?`,
      )
      .all(reason, limit) as Row[]
  ).map((r) => `${String(r.track)}: ${String(r.title)}`);
}

export function scoreDistribution(db: Db): { track: string; bucket: number; n: number }[] {
  return (
    db
      .prepare(
        `SELECT track, (score / 10) * 10 AS bucket, COUNT(*) AS n
         FROM scores GROUP BY track, bucket ORDER BY track, bucket`,
      )
      .all() as Row[]
  ).map((r) => ({ track: String(r.track), bucket: Number(r.bucket), n: Number(r.n) }));
}
