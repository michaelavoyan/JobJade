/**
 * Read-only audit of a market's signed company index.
 *
 * Prints and writes a compact JSON report covering board counts by ATS,
 * role totals, segment coverage and duplicate names. Optional inputs add
 * build-time aggregation catalog state and runtime yield history; neither
 * database is modified.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { CatalogDb } from "../src/engine/aggregation/catalog.ts";
import { defaultSeedSearchText } from "../src/engine/aggregation/seed-health.ts";
import {
  checkSeedBoards,
  isDefinitelyUnhealthySeed,
  type SeedHealthReport,
} from "../src/engine/aggregation/seed-health.ts";
import { ATS_NAMES } from "../src/index/schema.ts";
import type { CompanyIndex } from "../src/index/schema.ts";
import { parseIndex } from "../src/index/schema.ts";
import { verifyIndex } from "../src/index/verify.ts";
import type { Db } from "../src/storage/db.ts";

type Row = Record<string, unknown>;

export interface AtsAudit {
  boards: number;
  roles: number;
  withRoles: number;
  withoutRoles: number;
  segmented: number;
  unsegmented: number;
}

export interface CompanyIndexAudit {
  market: string;
  builtAt: string;
  ageHours: number;
  boards: number;
  totalRoles: number;
  withRoles: number;
  withoutRoles: number;
  segmented: number;
  unsegmented: number;
  byAts: Record<string, AtsAudit>;
  segments: Record<string, number>;
  companies: {
    distinct: number;
    multiBoard: number;
    duplicateNameGroups: Array<{ name: string; companyIds: string[] }>;
  };
}

export interface CatalogBoardAudit {
  total: number;
  active: number;
  segmented: number;
  explicitEmpty: number;
  pending: number;
  emptyRoles: number;
}

export interface CatalogSweepAudit {
  source: string;
  cursor: number | string;
  updatedAt: string;
}

export interface CatalogAudit {
  boards: CatalogBoardAudit & { inactive: number; segmentedWithoutCache: number };
  byAts: Record<string, CatalogBoardAudit>;
  companies: { total: number; withSegments: number; withoutSegments: number };
  classification: {
    cacheRows: number;
    bySource: Record<string, number>;
  };
  metadata: Record<string, string>;
  sweep: CatalogSweepAudit[];
  lastRuns: Array<{ at: string; summary: Record<string, unknown> | null }>;
}

export interface RuntimeBoardAudit {
  boards: number;
  enabled: number;
  disabled: number;
  byAts: Record<string, { boards: number; enabled: number; disabled: number }>;
  yield: {
    boardsWithHistory: number;
    boardsWithoutHistory: number;
    alwaysEmpty: Array<{ board: string; name: string; runs: number }>;
    last14Empty: Array<{ board: string; name: string; runs: number; enabled: boolean }>;
    retired: Array<{ board: string; name: string; runs: number }>;
  } | null;
}

export interface SourceFunnelAudit {
  threshold: number;
  bySource: Record<string, { jobs: number; active: number; scored: number; matched: number }>;
}

export interface AuditReport {
  generatedAt: string;
  market: string;
  signatureVerified: boolean;
  index: CompanyIndexAudit;
  catalog?: CatalogAudit;
  yield?: RuntimeBoardAudit;
  funnel?: SourceFunnelAudit;
  seeds?: SeedHealthReport;
}

export interface AuditCli {
  market: string;
  baseUrl: string;
  reportDir: string;
  minScore: number;
  verifySeeds: boolean;
  strictSeeds: boolean;
  seedAts?: string[];
  catalog?: string;
  runtimeDb?: string;
}

const sortedRecord = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b)),
  ) as Record<string, T>;

function tableExists(db: DatabaseSync, name: string): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name),
  );
}

/** Summarize the public signed index without any database. */
export function auditCompanyIndex(index: CompanyIndex, now = Date.now()): CompanyIndexAudit {
  const byAts: Record<string, AtsAudit> = {};
  const segments: Record<string, number> = {};
  const companies = new Map<string, number>();
  const names = new Map<string, Set<string>>();

  let totalRoles = 0;
  let withRoles = 0;
  let withoutRoles = 0;
  let segmented = 0;
  let unsegmented = 0;

  for (const board of index.boards) {
    const roles = Number.isFinite(board.roles) ? Number(board.roles) : 0;
    const hasRoles = roles > 0;
    const hasSegments = Boolean(board.segments?.length);
    const bucket =
      byAts[board.ats] ??
      (byAts[board.ats] = {
        boards: 0,
        roles: 0,
        withRoles: 0,
        withoutRoles: 0,
        segmented: 0,
        unsegmented: 0,
      });

    bucket.boards++;
    bucket.roles += roles;
    if (hasRoles) {
      bucket.withRoles++;
      totalRoles += roles;
      withRoles++;
    } else {
      bucket.withoutRoles++;
      withoutRoles++;
    }
    if (hasSegments) {
      bucket.segmented++;
      segmented++;
      for (const segment of board.segments ?? []) {
        segments[segment] = (segments[segment] ?? 0) + 1;
      }
    } else {
      bucket.unsegmented++;
      unsegmented++;
    }

    if (board.companyId) {
      companies.set(board.companyId, (companies.get(board.companyId) ?? 0) + 1);
      const key = board.name.trim().toLowerCase();
      const ids = names.get(key) ?? new Set<string>();
      ids.add(board.companyId);
      names.set(key, ids);
    }
  }

  const duplicateNameGroups = [...names.entries()]
    .filter(([, ids]) => ids.size > 1)
    .map(([name, ids]) => ({ name, companyIds: [...ids].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const builtAt = Number.isFinite(Date.parse(index.builtAt))
    ? Date.parse(index.builtAt)
    : now;
  return {
    market: index.market,
    builtAt: index.builtAt,
    ageHours: Math.round(((now - builtAt) / 3_600_000) * 100) / 100,
    boards: index.boards.length,
    totalRoles,
    withRoles,
    withoutRoles,
    segmented,
    unsegmented,
    byAts: sortedRecord(byAts),
    segments: sortedRecord(segments),
    companies: {
      distinct: companies.size,
      multiBoard: [...companies.values()].filter((count) => count > 1).length,
      duplicateNameGroups,
    },
  };
}

/** Audit the durable aggregation catalog state for one market. */
export function auditCatalog(db: CatalogDb, market: string): CatalogAudit {
  const country = market.toUpperCase();
  const rows = db
    .prepare(
      `SELECT b.ats AS ats,
              COUNT(*) AS total,
              SUM(CASE WHEN b.active = 1 THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN b.active = 1
                        AND EXISTS (SELECT 1 FROM company_segments s WHERE s.company_id = b.company_id)
                       THEN 1 ELSE 0 END) AS segmented,
              SUM(CASE WHEN b.active = 1
                        AND NOT EXISTS (SELECT 1 FROM company_segments s WHERE s.company_id = b.company_id)
                        AND EXISTS (SELECT 1 FROM board_classification c
                                    WHERE c.ats = b.ats AND c.ident = b.ident)
                       THEN 1 ELSE 0 END) AS explicit_empty,
              SUM(CASE WHEN b.active = 1
                        AND NOT EXISTS (SELECT 1 FROM company_segments s WHERE s.company_id = b.company_id)
                        AND NOT EXISTS (SELECT 1 FROM board_classification c
                                        WHERE c.ats = b.ats AND c.ident = b.ident)
                       THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN b.active = 1
                        AND EXISTS (SELECT 1 FROM company_segments s WHERE s.company_id = b.company_id)
                        AND NOT EXISTS (SELECT 1 FROM board_classification c
                                        WHERE c.ats = b.ats AND c.ident = b.ident)
                       THEN 1 ELSE 0 END) AS segmented_without_cache,
              SUM(CASE WHEN b.active = 1
                        AND (b.open_roles IS NULL OR b.open_roles = 0)
                       THEN 1 ELSE 0 END) AS empty_roles
       FROM boards b
       WHERE b.country = ?
       GROUP BY b.ats
       ORDER BY b.ats`,
    )
    .all(country) as Row[];

  const byAts: Record<string, CatalogBoardAudit> = {};
  const boards = {
    total: 0,
    active: 0,
    inactive: 0,
    segmented: 0,
    explicitEmpty: 0,
    pending: 0,
    emptyRoles: 0,
    segmentedWithoutCache: 0,
  };
  for (const row of rows) {
    const audit: CatalogBoardAudit = {
      total: Number(row.total ?? 0),
      active: Number(row.active ?? 0),
      segmented: Number(row.segmented ?? 0),
      explicitEmpty: Number(row.explicit_empty ?? 0),
      pending: Number(row.pending ?? 0),
      emptyRoles: Number(row.empty_roles ?? 0),
    };
    byAts[String(row.ats)] = audit;
    boards.total += audit.total;
    boards.active += audit.active;
    boards.segmented += audit.segmented;
    boards.explicitEmpty += audit.explicitEmpty;
    boards.pending += audit.pending;
    boards.emptyRoles += audit.emptyRoles;
    boards.segmentedWithoutCache += Number(row.segmented_without_cache ?? 0);
  }
  boards.inactive = boards.total - boards.active;

  const companyCounts = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN EXISTS (SELECT 1 FROM company_segments s WHERE s.company_id = c.id)
                       THEN 1 ELSE 0 END) AS with_segments
       FROM companies c WHERE c.country = ?`,
    )
    .get(country) as Row;
  const companiesTotal = Number(companyCounts?.total ?? 0);
  const companiesWithSegments = Number(companyCounts?.with_segments ?? 0);

  const sourceRows = db
    .prepare(
      `SELECT c.source AS source, COUNT(*) AS n
       FROM board_classification c
       JOIN boards b ON b.ats = c.ats AND b.ident = c.ident
       WHERE b.country = ?
       GROUP BY c.source
       ORDER BY c.source`,
    )
    .all(country) as Row[];
  const bySource: Record<string, number> = {};
  let cacheRows = 0;
  for (const row of sourceRows) {
    const n = Number(row.n ?? 0);
    bySource[String(row.source)] = n;
    cacheRows += n;
  }

  const metadata: Record<string, string> = {};
  if (tableExists(db, "catalog_meta")) {
    for (const row of db.prepare("SELECT key, value FROM catalog_meta ORDER BY key").all() as Row[]) {
      metadata[String(row.key)] = String(row.value);
    }
  }

  const sweep: CatalogSweepAudit[] = [];
  if (tableExists(db, "sweep_state")) {
    for (const row of db
      .prepare(
        "SELECT source, cursor, updated_at FROM sweep_state WHERE country = ? ORDER BY source",
      )
      .all(country) as Row[]) {
      sweep.push({
        source: String(row.source),
        cursor: Number(row.cursor ?? 0),
        updatedAt: String(row.updated_at ?? ""),
      });
    }
  }
  if (tableExists(db, "sweep_text_state")) {
    for (const row of db
      .prepare(
        "SELECT source, cursor, updated_at FROM sweep_text_state WHERE country = ? ORDER BY source",
      )
      .all(country) as Row[]) {
      sweep.push({
        source: String(row.source),
        cursor: String(row.cursor ?? ""),
        updatedAt: String(row.updated_at ?? ""),
      });
    }
  }

  const lastRuns: CatalogAudit["lastRuns"] = [];
  if (tableExists(db, "run_log")) {
    for (const row of db
      .prepare("SELECT at, summary FROM run_log WHERE country = ? ORDER BY id DESC LIMIT 5")
      .all(country) as Row[]) {
      let summary: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(String(row.summary ?? "null")) as unknown;
        if (parsed && typeof parsed === "object") summary = parsed as Record<string, unknown>;
      } catch {
        /* a malformed historical row is not a reason to fail the audit */
      }
      lastRuns.push({ at: String(row.at ?? ""), summary });
    }
  }

  return {
    boards,
    byAts: sortedRecord(byAts),
    companies: {
      total: companiesTotal,
      withSegments: companiesWithSegments,
      withoutSegments: companiesTotal - companiesWithSegments,
    },
    classification: { cacheRows, bySource: sortedRecord(bySource) },
    metadata: sortedRecord(metadata),
    sweep,
    lastRuns,
  };
}

/** Audit runtime board yield history (config/jobs.db). */
export function auditRuntimeBoards(db: Db): RuntimeBoardAudit {
  const boards = db
    .prepare("SELECT ats, ident, name, enabled FROM boards ORDER BY ats, ident")
    .all() as Row[];
  const byAts: Record<string, { boards: number; enabled: number; disabled: number }> = {};
  const boardInfo = new Map<
    string,
    { name: string; enabled: boolean; runs: number; maxFetched: number; last14: number[] }
  >();
  let enabledCount = 0;

  for (const row of boards) {
    const ats = String(row.ats);
    const key = `${ats}:${String(row.ident)}`;
    const enabled = Number(row.enabled) === 1;
    const bucket = byAts[ats] ?? (byAts[ats] = { boards: 0, enabled: 0, disabled: 0 });
    bucket.boards++;
    if (enabled) {
      bucket.enabled++;
      enabledCount++;
    } else {
      bucket.disabled++;
    }
    boardInfo.set(key, {
      name: String(row.name),
      enabled,
      runs: 0,
      maxFetched: 0,
      last14: [],
    });
  }

  const hasYield = tableExists(db, "board_yield");
  if (hasYield) {
    for (const row of db
      .prepare("SELECT ats, ident, fetched FROM board_yield ORDER BY at DESC")
      .all() as Row[]) {
      const key = `${String(row.ats)}:${String(row.ident)}`;
      const info = boardInfo.get(key);
      if (!info) continue;
      const fetched = Number(row.fetched ?? 0);
      info.runs++;
      info.maxFetched = Math.max(info.maxFetched, fetched);
      if (info.last14.length < 14) info.last14.push(fetched);
    }
  }

  const alwaysEmpty: Array<{ board: string; name: string; runs: number }> = [];
  const last14Empty: Array<{
    board: string;
    name: string;
    runs: number;
    enabled: boolean;
  }> = [];
  const retired: Array<{ board: string; name: string; runs: number }> = [];
  let boardsWithHistory = 0;

  for (const [key, info] of boardInfo) {
    if (info.runs > 0) {
      boardsWithHistory++;
      if (info.maxFetched === 0) {
        alwaysEmpty.push({ board: key, name: info.name, runs: info.runs });
      }
      if (info.last14.length >= 14 && info.last14.every((value) => value === 0)) {
        last14Empty.push({
          board: key,
          name: info.name,
          runs: info.runs,
          enabled: info.enabled,
        });
      }
    }
    if (!info.enabled) retired.push({ board: key, name: info.name, runs: info.runs });
  }

  const byRuns = (a: { runs: number; board: string }, b: { runs: number; board: string }) =>
    b.runs - a.runs || a.board.localeCompare(b.board);
  alwaysEmpty.sort(byRuns);
  last14Empty.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.board.localeCompare(b.board));
  retired.sort(byRuns);

  return {
    boards: boards.length,
    enabled: enabledCount,
    disabled: boards.length - enabledCount,
    byAts: sortedRecord(byAts),
    yield: hasYield
      ? {
          boardsWithHistory,
          boardsWithoutHistory: boards.length - boardsWithHistory,
          alwaysEmpty,
          last14Empty,
          retired,
        }
      : null,
  };
}

/** Per-source collection/scoring funnel from the local runtime database. */
export function auditSourceFunnel(db: Db, threshold = 65): SourceFunnelAudit {
  if (!tableExists(db, "jobs")) return { threshold, bySource: {} };
  const hasScores = tableExists(db, "scores");
  const rows = hasScores
    ? (db
        .prepare(
          `SELECT j.source AS source,
                  COUNT(*) AS jobs,
                  SUM(CASE WHEN j.active = 1 THEN 1 ELSE 0 END) AS active,
                  COUNT(sc.job_id) AS scored,
                  SUM(CASE WHEN sc.score >= ? THEN 1 ELSE 0 END) AS matched
           FROM jobs j
           LEFT JOIN (
             SELECT job_id, MAX(score) AS score FROM scores GROUP BY job_id
           ) sc ON sc.job_id = j.id
           GROUP BY j.source
           ORDER BY jobs DESC`,
        )
        .all(threshold) as Row[])
    : (db
        .prepare(
          `SELECT source, COUNT(*) AS jobs,
                  SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active
           FROM jobs GROUP BY source ORDER BY jobs DESC`,
        )
        .all() as Row[]);
  const bySource: SourceFunnelAudit["bySource"] = {};
  for (const row of rows) {
    bySource[String(row.source)] = {
      jobs: Number(row.jobs ?? 0),
      active: Number(row.active ?? 0),
      scored: Number(row.scored ?? 0),
      matched: Number(row.matched ?? 0),
    };
  }
  return { threshold, bySource: sortedRecord(bySource) };
}

export function parseAuditArgs(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
): AuditCli {
  let market = env.AUDIT_MARKET ?? "IL";
  let baseUrl = env.AUDIT_BASE_URL ?? "https://jobjade.com";
  let reportDir = env.AUDIT_REPORT_DIR ?? "out/audit";
  let minScore = Number(env.MIN_SCORE ?? 65);
  if (!Number.isInteger(minScore) || minScore < 0) minScore = 65;
  let verifySeeds = false;
  let strictSeeds = false;
  let seedAts: string[] | undefined;
  let catalog: string | undefined;
  let runtimeDb: string | undefined;

  const valueAfter = (index: number, flag: string): string => {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--market") market = valueAfter(i++, "--market");
    else if (arg.startsWith("--market=")) market = arg.slice("--market=".length);
    else if (arg === "--base-url") baseUrl = valueAfter(i++, "--base-url");
    else if (arg.startsWith("--base-url=")) baseUrl = arg.slice("--base-url=".length);
    else if (arg === "--report-dir") reportDir = valueAfter(i++, "--report-dir");
    else if (arg.startsWith("--report-dir=")) reportDir = arg.slice("--report-dir=".length);
    else if (arg === "--catalog") catalog = valueAfter(i++, "--catalog");
    else if (arg.startsWith("--catalog=")) catalog = arg.slice("--catalog=".length);
    else if (arg === "--runtime-db") runtimeDb = valueAfter(i++, "--runtime-db");
    else if (arg.startsWith("--runtime-db=")) runtimeDb = arg.slice("--runtime-db=".length);
    else if (arg === "--min-score") {
      const value = Number(valueAfter(i++, "--min-score"));
      if (!Number.isInteger(value) || value < 0) throw new Error("--min-score must be a non-negative integer");
      minScore = value;
    } else if (arg.startsWith("--min-score=")) {
      const value = Number(arg.slice("--min-score=".length));
      if (!Number.isInteger(value) || value < 0) throw new Error("--min-score must be a non-negative integer");
      minScore = value;
    } else if (arg === "--verify-seeds") verifySeeds = true;
    else if (arg === "--strict-seeds") strictSeeds = true;
    else if (arg === "--seed-ats" || arg.startsWith("--seed-ats=")) {
      const raw = arg === "--seed-ats" ? valueAfter(i++, "--seed-ats") : arg.slice("--seed-ats=".length);
      const values = [...new Set(raw.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean))];
      if (!values.length || values.some((value) => !(ATS_NAMES as readonly string[]).includes(value as (typeof ATS_NAMES)[number]))) {
        throw new Error("--seed-ats must list known ATS names");
      }
      seedAts = values;
      verifySeeds = true;
    } else throw new Error(`unknown argument "${arg}"`);
  }
  market = market.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(market)) throw new Error(`market must be a two-letter code, got "${market}"`);
  return {
    market,
    baseUrl: baseUrl.replace(/\/+$/, ""),
    reportDir,
    minScore,
    verifySeeds,
    strictSeeds,
    ...(seedAts ? { seedAts } : {}),
    ...(catalog ? { catalog } : {}),
    ...(runtimeDb ? { runtimeDb } : {}),
  };
}

export async function fetchPublishedIndex(
  market: string,
  baseUrl: string,
): Promise<{ payload: string; signature: string }> {
  const res = await fetch(
    `${baseUrl.replace(/\/+$/, "")}/api/companies?market=${encodeURIComponent(market)}`,
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) },
  );
  if (!res.ok) throw new Error(`GET /api/companies failed: HTTP ${res.status}`);
  const body = (await res.json()) as { payload?: unknown; signature?: unknown };
  if (typeof body.payload !== "string" || typeof body.signature !== "string" || !body.payload || !body.signature) {
    throw new Error("company index response has no payload and signature");
  }
  return { payload: body.payload, signature: body.signature };
}

export async function loadAuditIndex(
  payload: string,
  signature: string,
  market: string,
  publicKey?: string,
): Promise<{ index: CompanyIndex; signatureVerified: boolean }> {
  if (publicKey?.trim()) {
    const index = await verifyIndex(payload, signature, publicKey.trim(), { market });
    return { index, signatureVerified: true };
  }
  const parsed = JSON.parse(payload) as unknown;
  const index = parseIndex(parsed);
  if (index.market !== market.toUpperCase()) {
    throw new Error(`index is for ${index.market}, expected ${market.toUpperCase()}`);
  }
  return { index, signatureVerified: false };
}

export function formatAuditSummary(report: AuditReport): string {
  const i = report.index;
  const lines = [
    `${report.market} index: ${i.boards} board(s) · ${i.totalRoles} role(s) · built ${i.builtAt} (${i.ageHours.toFixed(1)}h old)`,
    `  platforms: ${Object.entries(i.byAts)
      .map(([ats, value]) => `${ats} ${value.boards}`)
      .join(" · ")}`,
    `  segments: ${i.segmented} labeled · ${i.unsegmented} unlabeled · ${i.companies.distinct} companies (${report.signatureVerified ? "signature verified" : "signature not verified"})`,
  ];
  if (report.catalog) {
    const c = report.catalog.boards;
    lines.push(
      `  catalog: ${c.active} active / ${c.total} boards · ${c.segmented} segmented · ${c.explicitEmpty} explicit empty · ${c.pending} pending · ${report.catalog.companies.total} companies`,
    );
  }
  if (report.yield?.yield) {
    const y = report.yield.yield;
    lines.push(
      `  runtime: ${report.yield.boards} boards · ${report.yield.disabled} retired · ${y.alwaysEmpty.length} always empty · ${y.last14Empty.length} last-14 empty`,
    );
  }
  if (report.funnel) {
    lines.push(
      `  funnel (>=${report.funnel.threshold}): ${Object.entries(report.funnel.bySource)
        .map(([source, value]) => `${source} ${value.jobs}/${value.scored}/${value.matched}`)
        .join(" · ")} (jobs/scored/matches)`,
    );
  }
  if (report.seeds) {
    lines.push(
      `  seeds: ${report.seeds.healthy}/${report.seeds.total} healthy · ${report.seeds.unhealthy} unhealthy`,
    );
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  const cli = parseAuditArgs(process.argv.slice(2));
  const { payload, signature } = await fetchPublishedIndex(cli.market, cli.baseUrl);
  const publicKey = (process.env.INDEX_PUBLIC_KEY ?? "").trim();
  const loaded = await loadAuditIndex(payload, signature, cli.market, publicKey || undefined);

  let catalog: CatalogAudit | undefined;
  if (cli.catalog) {
    const db = new DatabaseSync(resolve(cli.catalog), { readOnly: true });
    try {
      catalog = auditCatalog(db, cli.market);
    } finally {
      db.close();
    }
  }
  let runtime: RuntimeBoardAudit | undefined;
  let funnel: SourceFunnelAudit | undefined;
  if (cli.runtimeDb) {
    const db = new DatabaseSync(resolve(cli.runtimeDb), { readOnly: true });
    try {
      runtime = auditRuntimeBoards(db);
      funnel = auditSourceFunnel(db, cli.minScore);
    } finally {
      db.close();
    }
  }
  const seeds = cli.verifySeeds
    ? await checkSeedBoards(cli.market, {
        searchText: defaultSeedSearchText(cli.market),
        ...(cli.seedAts ? { ats: cli.seedAts } : {}),
      })
    : undefined;

  const report: AuditReport = {
    generatedAt: new Date().toISOString(),
    market: cli.market,
    signatureVerified: loaded.signatureVerified,
    index: auditCompanyIndex(loaded.index),
    ...(catalog ? { catalog } : {}),
    ...(runtime ? { yield: runtime } : {}),
    ...(funnel ? { funnel } : {}),
    ...(seeds ? { seeds } : {}),
  };
  mkdirSync(cli.reportDir, { recursive: true });
  const reportPath = resolve(cli.reportDir, `${cli.market.toLowerCase()}.json`);
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(formatAuditSummary(report));
  console.log(`report: ${reportPath}`);
  if (cli.strictSeeds && report.seeds) {
    const dead = report.seeds.entries.filter(isDefinitelyUnhealthySeed);
    if (dead.length) {
      for (const entry of dead) {
        console.error(`unhealthy seed: ${entry.ats}:${entry.ident} (${entry.error ?? "unhealthy"})`);
      }
      process.exitCode = 1;
    }
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
