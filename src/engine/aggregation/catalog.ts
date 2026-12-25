/**
 * Durable, normalized aggregation catalog for the shared company index.
 *
 * This SQLite file is the build-time source of truth: countries, companies,
 * their segment labels, ATS boards and registry sweep cursors. The browser
 * never receives this database; it receives the smaller signed JSON catalog
 * derived from it.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CompanyIndex, IndexBoard } from "../../index/schema.ts";
import { SEGMENTS, normalizeSegmentIds } from "../../shared/segments.ts";

type Row = Record<string, unknown>;
export type CatalogDb = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS segments (
  id      TEXT PRIMARY KEY,
  label   TEXT NOT NULL,
  context TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS companies (
  id              TEXT PRIMARY KEY,
  country         TEXT NOT NULL,
  name            TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  registry_id     TEXT,
  website         TEXT,
  domain          TEXT,
  first_seen      TEXT NOT NULL,
  last_seen       TEXT NOT NULL,
  UNIQUE(country, normalized_name)
);
CREATE TABLE IF NOT EXISTS company_segments (
  company_id    TEXT NOT NULL,
  segment_id    TEXT NOT NULL,
  source        TEXT NOT NULL,
  confidence    REAL,
  classified_at TEXT NOT NULL,
  PRIMARY KEY (company_id, segment_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (segment_id) REFERENCES segments(id)
);
CREATE TABLE IF NOT EXISTS boards (
  ats          TEXT NOT NULL,
  ident        TEXT NOT NULL,
  country      TEXT NOT NULL,
  company_id   TEXT NOT NULL,
  name         TEXT NOT NULL,
  token        TEXT,
  open_roles   INTEGER,
  first_seen   TEXT NOT NULL,
  last_seen    TEXT NOT NULL,
  last_checked TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (ats, ident),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS board_classification (
  ats           TEXT NOT NULL,
  ident         TEXT NOT NULL,
  source        TEXT NOT NULL,
  classified_at TEXT NOT NULL,
  PRIMARY KEY (ats, ident)
);
CREATE TABLE IF NOT EXISTS discovery_sources (
  id            TEXT PRIMARY KEY,
  country       TEXT NOT NULL,
  url           TEXT NOT NULL,
  license       TEXT NOT NULL,
  attribution   TEXT NOT NULL,
  last_modified TEXT,
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sweep_state (
  country    TEXT NOT NULL,
  source     TEXT NOT NULL,
  cursor     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (country, source)
);
CREATE TABLE IF NOT EXISTS sweep_text_state (
  country    TEXT NOT NULL,
  source     TEXT NOT NULL,
  cursor     TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (country, source)
);
CREATE TABLE IF NOT EXISTS catalog_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  country TEXT NOT NULL,
  at      TEXT NOT NULL,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS boards_country ON boards(country, active);
CREATE INDEX IF NOT EXISTS boards_country_order ON boards(country, active, ats, ident);
CREATE INDEX IF NOT EXISTS boards_company ON boards(company_id);
CREATE INDEX IF NOT EXISTS company_segments_segment ON company_segments(segment_id);
CREATE INDEX IF NOT EXISTS company_segments_by_segment ON company_segments(segment_id, company_id);
`;

export interface CatalogBoardInput {
  ats: string;
  ident: string;
  name: string;
  token?: string;
  openRoles?: number;
  companyId?: string;
  segments?: string[];
}

export interface CatalogBoard extends IndexBoard {
  companyId: string;
  segments: string[];
}

export interface UnclassifiedBoard {
  ats: string;
  ident: string;
  name: string;
  companyId: string;
}

export interface DiscoverySource {
  id: string;
  country: string;
  url: string;
  license: string;
  attribution: string;
  lastModified: string | null;
  updatedAt: string;
}

export interface SweepState {
  cursor: number;
  updatedAt: string;
}

const defaultNow = (): string => new Date().toISOString();

function normalizeName(value: string): string {
  const ascii = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return ascii || value.trim().toLowerCase();
}

export function companyIdFor(country: string, name: string): string {
  return `${country.trim().toLowerCase()}:${normalizeName(name).slice(0, 80)}`;
}

/** Existing catalogs predate the public tenant token column. */
function migrateCatalog(db: CatalogDb): void {
  const columns = db.prepare("PRAGMA table_info(boards)").all() as Row[];
  if (!columns.some((column) => String(column.name) === "token")) {
    db.exec("ALTER TABLE boards ADD COLUMN token TEXT");
  }
}

export function openCatalog(path = ":memory:"): CatalogDb {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrateCatalog(db);
  const insertSegment = db.prepare(
    "INSERT INTO segments (id, label, context) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET label = excluded.label, context = excluded.context",
  );
  db.exec("BEGIN");
  try {
    for (const segment of SEGMENTS) insertSegment.run(segment.id, segment.label, segment.context);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return db;
}

function writeCompany(
  db: CatalogDb,
  country: string,
  name: string,
  at: string,
  explicitId?: string,
): string {
  const normalized = normalizeName(name);
  const id = explicitId?.trim() || companyIdFor(country, name);
  db.prepare(
    `INSERT INTO companies (id, country, name, normalized_name, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen`,
  ).run(id, country.toUpperCase(), name, normalized, at, at);
  return id;
}

function writeBoard(
  db: CatalogDb,
  country: string,
  board: CatalogBoardInput,
  companyId: string,
  at: string,
): void {
  db.prepare(
    `INSERT INTO boards
       (ats, ident, country, company_id, name, token, open_roles, first_seen, last_seen, last_checked, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(ats, ident) DO UPDATE SET
       country = excluded.country,
       company_id = excluded.company_id,
       name = excluded.name,
       token = COALESCE(excluded.token, boards.token),
       open_roles = COALESCE(excluded.open_roles, boards.open_roles),
       last_seen = excluded.last_seen,
       last_checked = excluded.last_checked,
       active = 1`,
  ).run(
    board.ats,
    board.ident,
    country.toUpperCase(),
    companyId,
    board.name,
    board.token ?? null,
    board.openRoles ?? null,
    at,
    at,
    at,
  );
}

function writeSegments(
  db: CatalogDb,
  companyId: string,
  segments: string[],
  source: string,
  confidence: number | null,
  at: string,
): void {
  db.prepare("DELETE FROM company_segments WHERE company_id = ?").run(companyId);
  const insert = db.prepare(
    "INSERT INTO company_segments (company_id, segment_id, source, confidence, classified_at) VALUES (?, ?, ?, ?, ?)",
  );
  for (const segment of segments) insert.run(companyId, segment, source, confidence, at);
}

/** Insert or refresh known boards for one country. */
export function recordCatalogBoards(
  db: CatalogDb,
  country: string,
  boards: CatalogBoardInput[],
  at = defaultNow(),
): number {
  if (!boards.length) return 0;
  let count = 0;
  db.exec("BEGIN");
  try {
    for (const board of boards) {
      const companyId = writeCompany(db, country, board.name, at, board.companyId);
      writeBoard(db, country, board, companyId, at);
      if (board.segments?.length) {
        const segments = normalizeSegmentIds(board.segments, 3).sort();
        if (segments.length) writeSegments(db, companyId, segments, "index", 1, at);
      }
      count++;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return count;
}

/** Seed the catalog from the previous signed index so history survives a fresh build. */
export function mergeIndexIntoCatalog(
  db: CatalogDb,
  index: CompanyIndex,
  at = defaultNow(),
): number {
  return recordCatalogBoards(
    db,
    index.market,
    index.boards.map((board) => ({
      ats: board.ats,
      ident: board.ident,
      name: board.name,
      ...(board.roles ? { openRoles: board.roles } : {}),
      ...(board.companyId ? { companyId: board.companyId } : {}),
      ...(board.token ? { token: board.token } : {}),
      ...(board.segments?.length ? { segments: board.segments } : {}),
    })),
    at,
  );
}

/** Add labels without erasing another source's labels; total stays capped at 3. */
export function addCompanySegments(
  db: CatalogDb,
  companyId: string,
  segments: string[],
  source = "usaspending",
  at = defaultNow(),
): string[] {
  const normalized = normalizeSegmentIds(segments, 3).sort();
  if (!normalized.length) return [];
  const rows = db
    .prepare(
      "SELECT segment_id, source, confidence, classified_at FROM company_segments WHERE company_id = ?",
    )
    .all(companyId) as Row[];
  const existing = new Map(
    rows.map((row) => [
      String(row.segment_id),
      {
        source: String(row.source),
        confidence: row.confidence === null ? null : Number(row.confidence),
        classifiedAt: String(row.classified_at),
      },
    ]),
  );
  const merged = normalizeSegmentIds([...existing.keys(), ...normalized], 3).sort();
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM company_segments WHERE company_id = ?").run(companyId);
    const insert = db.prepare(
      "INSERT INTO company_segments (company_id, segment_id, source, confidence, classified_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const segment of merged) {
      const old = existing.get(segment);
      insert.run(
        companyId,
        segment,
        old?.source ?? source,
        old?.confidence ?? null,
        old?.classifiedAt ?? at,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return normalized;
}

export function saveCompanySegments(
  db: CatalogDb,
  companyId: string,
  segments: string[],
  source = "llm",
  confidence: number | null = null,
  at = defaultNow(),
): string[] {
  const normalized = normalizeSegmentIds(segments, 3).sort();
  db.exec("BEGIN");
  try {
    writeSegments(db, companyId, normalized, source, confidence, at);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return normalized;
}

function segmentMap(db: CatalogDb): Map<string, string[]> {
  const rows = db
    .prepare("SELECT company_id, segment_id FROM company_segments ORDER BY segment_id")
    .all() as Row[];
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const companyId = String(row.company_id);
    const list = map.get(companyId) ?? [];
    list.push(String(row.segment_id));
    map.set(companyId, list);
  }
  return map;
}

/** Active boards in the shape of the signed serving index. */
export function catalogBoards(db: CatalogDb, country: string): CatalogBoard[] {
  const rows = db
    .prepare(
      `SELECT ats, ident, name, token, open_roles, company_id
       FROM boards
       WHERE country = ? AND active = 1
       ORDER BY ats, ident`,
    )
    .all(country.toUpperCase()) as Row[];
  const labeled = segmentMap(db);
  return rows.map((row) => {
    const companyId = String(row.company_id);
    const roles = Number(row.open_roles ?? 0);
    return {
      ats: String(row.ats),
      ident: String(row.ident),
      name: String(row.name),
      companyId,
      ...(row.token ? { token: String(row.token) } : {}),
      segments: labeled.get(companyId) ?? [],
      ...(Number.isFinite(roles) && roles > 0 ? { roles: Math.round(roles) } : {}),
    };
  });
}

export function unclassifiedCatalogBoards(db: CatalogDb, country: string): UnclassifiedBoard[] {
  const rows = db
    .prepare(
      `SELECT b.ats, b.ident, b.name, b.company_id
       FROM boards b
       WHERE b.country = ? AND b.active = 1
         AND NOT EXISTS (SELECT 1 FROM company_segments s WHERE s.company_id = b.company_id)
         AND NOT EXISTS (
           SELECT 1 FROM board_classification c WHERE c.ats = b.ats AND c.ident = b.ident
         )
       ORDER BY b.ats, b.ident`,
    )
    .all(country.toUpperCase()) as Row[];
  return rows.map((row) => ({
    ats: String(row.ats),
    ident: String(row.ident),
    name: String(row.name),
    companyId: String(row.company_id),
  }));
}

/** Cache the classification attempt, including an explicit empty result. */
export function markBoardClassified(
  db: CatalogDb,
  ats: string,
  ident: string,
  source = "llm",
  at = defaultNow(),
): void {
  db.prepare(
    `INSERT INTO board_classification (ats, ident, source, classified_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(ats, ident) DO UPDATE SET source = excluded.source, classified_at = excluded.classified_at`,
  ).run(ats, ident, source, at);
}

export function getSweepState(
  db: CatalogDb,
  country: string,
  source: string,
): SweepState | null {
  const row = db
    .prepare("SELECT cursor, updated_at FROM sweep_state WHERE country = ? AND source = ?")
    .get(country.toUpperCase(), source) as Row | undefined;
  return row ? { cursor: Number(row.cursor), updatedAt: String(row.updated_at) } : null;
}

export function setSweepState(
  db: CatalogDb,
  country: string,
  source: string,
  cursor: number,
  at = defaultNow(),
): void {
  db.prepare(
    `INSERT INTO sweep_state (country, source, cursor, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(country, source) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
  ).run(country.toUpperCase(), source, Math.max(0, Math.floor(cursor)), at);
}

export interface TextSweepState {
  cursor: string;
  updatedAt: string;
}

/** Keyset cursors (opaque ids) for sources that cannot use a numeric offset. */
export function getTextSweepState(
  db: CatalogDb,
  country: string,
  source: string,
): TextSweepState | null {
  const row = db
    .prepare("SELECT cursor, updated_at FROM sweep_text_state WHERE country = ? AND source = ?")
    .get(country.toUpperCase(), source) as Row | undefined;
  return row ? { cursor: String(row.cursor), updatedAt: String(row.updated_at) } : null;
}

export function setTextSweepState(
  db: CatalogDb,
  country: string,
  source: string,
  cursor: string,
  at = defaultNow(),
): void {
  db.prepare(
    `INSERT INTO sweep_text_state (country, source, cursor, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(country, source) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
  ).run(country.toUpperCase(), source, cursor, at);
}

export interface DiscoverySourceInput {
  id: string;
  country: string;
  url: string;
  license: string;
  attribution: string;
  lastModified?: string | null;
  updatedAt?: string;
}

export function recordDiscoverySource(db: CatalogDb, source: DiscoverySourceInput): void {
  db.prepare(
    `INSERT INTO discovery_sources (id, country, url, license, attribution, last_modified, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       country = excluded.country,
       url = excluded.url,
       license = excluded.license,
       attribution = excluded.attribution,
       last_modified = excluded.last_modified,
       updated_at = excluded.updated_at`,
  ).run(
    source.id,
    source.country.toUpperCase(),
    source.url,
    source.license,
    source.attribution,
    source.lastModified ?? null,
    source.updatedAt ?? defaultNow(),
  );
}

export function getDiscoverySource(db: CatalogDb, id: string): DiscoverySource | null {
  const row = db.prepare("SELECT * FROM discovery_sources WHERE id = ?").get(id) as Row | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    country: String(row.country),
    url: String(row.url),
    license: String(row.license),
    attribution: String(row.attribution),
    lastModified: row.last_modified ? String(row.last_modified) : null,
    updatedAt: String(row.updated_at),
  };
}

export function getCatalogMeta(db: CatalogDb, key: string): string | null {
  const row = db.prepare("SELECT value FROM catalog_meta WHERE key = ?").get(key) as
    | Row
    | undefined;
  return row ? String(row.value) : null;
}

export function setCatalogMeta(db: CatalogDb, key: string, value: string): void {
  db.prepare(
    `INSERT INTO catalog_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

export function recordCatalogRun(
  db: CatalogDb,
  country: string,
  summary: Record<string, unknown>,
  at = defaultNow(),
): void {
  db.prepare("INSERT INTO run_log (country, at, summary) VALUES (?, ?, ?)").run(
    country.toUpperCase(),
    at,
    JSON.stringify(summary),
  );
}
