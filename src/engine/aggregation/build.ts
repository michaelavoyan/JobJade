/**
 * One market's aggregation build.
 *
 * The build uses a throwaway runtime config/database for the existing scan,
 * persists durable catalog state in SQLite, merges the previous signed index
 * when the catalog is empty, runs the bounded IL registry sweep, classifies
 * only new boards, then signs the compact serving index.
 */
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDir, setConfigDir, templatesDir } from "../util.ts";
import { listBoards, open, upsertBoards } from "../../storage/db.ts";
import { runScan } from "../pipeline.ts";
import { defaultOptions } from "../run/types.ts";
import { loadMarket, type Market } from "../config.ts";
import { discoverFromList } from "../discover-list.ts";
import { provider } from "../score/llm.ts";
import {
  canonicalIndex,
  type CompanyIndex,
  type IndexBoard,
} from "../../index/schema.ts";
import { publicKeyFrom, signIndex } from "../../index/sign.ts";
import { verifyIndex } from "../../index/verify.ts";
import { attemptedNames } from "../../storage/db.ts";
import {
  catalogBoards,
  markBoardClassified,
  mergeIndexIntoCatalog,
  openCatalog,
  recordCatalogBoards,
  recordCatalogRun,
  saveCompanySegments,
  setCatalogMeta,
  unclassifiedCatalogBoards,
  type CatalogBoardInput,
} from "./catalog.ts";
import { loadSeedBoards } from "./seeds.ts";
import {
  checkSeedBoards,
  defaultSeedSearchText,
  isDefinitelyUnhealthySeed,
  type SeedHealthReport,
} from "./seed-health.ts";
import { sampleBoardEvidence, type EvidenceOptions } from "./evidence.ts";
import { classifyBoardSegments, type BoardEvidence, type ClassifyOptions } from "./classify.ts";
import { sweepIsraelRegistry, type SweepInput } from "./sweep.ts";
import { sweepUsaSpending } from "./usaspending.ts";
import { sweepUsRegistries } from "./us-registry.ts";

export interface BuildMarketSpec {
  code: string;
  file: string;
}

export interface BuildMarketOptions {
  market: BuildMarketSpec;
  privateKey: string;
  /** Repository variable INDEX_PUBLIC_KEY, when configured. */
  configuredPublicKey?: string;
  /** Durable SQLite catalog path; defaults to an in-memory catalog. */
  statePath?: string;
  /** Override curated board seeds; default loads seeds/<market>-boards.json. */
  seedBoards?: CatalogBoardInput[];
  /** Verify live seed endpoints before recording (default true for auto-loaded seeds). */
  verifySeeds?: boolean;
  /** Injectable seed health checker for tests. */
  seedHealth?: (market: string) => Promise<SeedHealthReport>;
  /** Hourly ICA backfill: only sweep the Israel registry and publish the catalog. */
  icaOnly?: boolean;
  /** Override the registry page size for bounded backfill runs (max 32,000). */
  icaWindowRows?: number;
  /** Self-chaining US backfill: only sweep the state registries and publish. */
  usBackfillOnly?: boolean;
  /** Override the US registry page size for bounded backfill runs (max 32,000). */
  usRegistryWindowRows?: number;
  fetchIndex?: (market: string) => Promise<{ payload: string; signature: string } | null>;
  runScan?: typeof runScan;
  sweep?: typeof sweepIsraelRegistry;
  usSweep?: typeof sweepUsaSpending;
  usRegistrySweep?: typeof sweepUsRegistries;
  evidence?: (
    boards: IndexBoard[],
    market: Market,
    options?: EvidenceOptions,
  ) => Promise<BoardEvidence[]>;
  classify?: (
    evidence: BoardEvidence[],
    options?: ClassifyOptions,
  ) => Promise<Map<string, string[]>>;
  chatFn?: ClassifyOptions["chatFn"];
  now?: () => Date;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}

export interface BuildMarketResult {
  index: CompanyIndex;
  payload: string;
  signature: string;
  publicKey: string;
  boards: number;
  classified: number;
}

const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export async function fetchPublishedIndex(
  market: string,
): Promise<{ payload: string; signature: string } | null> {
  try {
    const res = await fetch(
      `https://jobjade.com/api/companies?market=${encodeURIComponent(market)}`,
      { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { payload?: unknown; signature?: unknown };
    if (typeof body.payload !== "string" || typeof body.signature !== "string") return null;
    if (!body.payload || !body.signature) return null;
    return { payload: body.payload, signature: body.signature };
  } catch {
    return null;
  }
}

export async function buildMarketIndex(options: BuildMarketOptions): Promise<BuildMarketResult> {
  const code = options.market.code.toUpperCase();
  if (options.icaOnly && code !== "IL") {
    throw new Error("icaOnly is only supported for the IL market");
  }
  if (options.usBackfillOnly && code !== "US") {
    throw new Error("usBackfillOnly is only supported for the US market");
  }
  const log = options.log ?? ((message: string) => console.log(message));
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const now = options.now ?? (() => new Date());
  const at = now().toISOString();
  const publicKey = publicKeyFrom(options.privateKey);
  if (options.configuredPublicKey && options.configuredPublicKey !== publicKey) {
    throw new Error("INDEX_PUBLIC_KEY does not match INDEX_SIGNING_KEY");
  }

  const dir = mkdtempSync(join(tmpdir(), `jobjade-index-${code.toLowerCase()}-`));
  const beforeDir = configDir();
  cpSync(join(templatesDir(), "profile.yaml"), join(dir, "profile.yaml"));
  cpSync(join(templatesDir(), options.market.file), join(dir, "market.yaml"));
  setConfigDir(dir);
  const catalog = openCatalog(options.statePath ?? ":memory:");
  const db = open();
  try {

    const existing = catalogBoards(catalog, code);
    if (!existing.length) {
      const fetchIndex = options.fetchIndex ?? fetchPublishedIndex;
      try {
        const previous = await fetchIndex(code);
        if (previous) {
          const index = await verifyIndex(previous.payload, previous.signature, publicKey, {
            market: code,
          });
          mergeIndexIntoCatalog(catalog, index, at);
          log(`${code} catalog seeded from previous signed index (${index.boards.length} board(s))`);
        }
      } catch (error) {
        warn(`previous index not merged: ${(error as Error).message}`);
      }
    }

    const loadedSeeds = options.seedBoards ?? loadSeedBoards(code);
    let curated = loadedSeeds;
    const verifySeeds = options.verifySeeds ?? options.seedBoards === undefined;
    if (loadedSeeds.length && verifySeeds) {
      const health = options.seedHealth
        ? await options.seedHealth(code)
        : await checkSeedBoards(code, {
            boards: loadedSeeds,
            searchText: defaultSeedSearchText(code),
          });
      const unhealthy = new Map(
        health.entries.filter(isDefinitelyUnhealthySeed).map((entry) => [`${entry.ats}:${entry.ident}`, entry]),
      );
      for (const entry of health.entries) {
        if (unhealthy.has(`${entry.ats}:${entry.ident}`)) {
          warn(`seed skipped: ${entry.ats}:${entry.ident} (${entry.error ?? "unhealthy"})`);
        } else if (!entry.ok) {
          warn(`seed check transient: ${entry.ats}:${entry.ident} (${entry.error ?? "unknown"})`);
        }
      }
      curated = loadedSeeds.filter((board) => !unhealthy.has(`${board.ats}:${board.ident}`));
      log(`${code} seed health: ${health.healthy}/${health.total} healthy · ${curated.length} published`);
    }
    if (curated.length) {
      recordCatalogBoards(catalog, code, curated, at);
      log(`${code} curated seeds: ${curated.length} board(s)`);
    }

    const seed = catalogBoards(catalog, code);
    upsertBoards(
      db,
      seed.map((board) => ({
        ats: board.ats,
        ident: board.ident,
        name: board.name,
        ...(board.token ? { token: board.token } : {}),
        ...(board.roles ? { openRoles: board.roles } : {}),
        segments: board.segments,
      })),
    );

    if (!options.icaOnly && !options.usBackfillOnly) {
      const scanFn = options.runScan ?? runScan;
      try {
        await scanFn(db, {
          options: { ...defaultOptions("scan") },
        });
      } catch (error) {
        throw new Error(`${code} scan failed: ${(error as Error).message}`);
      }
    }

    const runtimeBoards = listBoards(db, false);
    recordCatalogBoards(
      catalog,
      code,
      runtimeBoards.map((board) => ({
        ats: board.ats,
        ident: board.ident,
        name: board.name,
        ...(board.token ? { token: board.token } : {}),
        ...(board.openRoles && board.openRoles > 0 ? { openRoles: board.openRoles } : {}),
        ...(board.segments.length ? { segments: board.segments } : {}),
      })),
      at,
    );

    let sweepSummary: Record<string, unknown> | null = null;
    let usSweepSummary: Record<string, unknown> | null = null;
    let usRegistrySweepSummary: Record<string, unknown> | null = null;
    const skip = new Set([
      ...runtimeBoards.map((board) => keyOf(board.name)),
      ...[...attemptedNames(db)].map(keyOf),
    ]);
    if (code === "IL") {
      const sweepFn = options.sweep ?? sweepIsraelRegistry;
      try {
        const sweepInput: SweepInput = {
          db: catalog,
          skip,
          ...(options.icaWindowRows ? { limit: options.icaWindowRows } : {}),
          discover: async (request) =>
            discoverFromList({
              names: request.names,
              limit: request.limit,
            }),
          now: () => now().toISOString(),
        };
        const result = await sweepFn(sweepInput);
        if (options.icaOnly && result.cycleComplete) {
          setCatalogMeta(catalog, "ica_backfill_completed_at", at);
        }
        sweepSummary = {
          total: result.total,
          offset: result.offset,
          names: result.names,
          probed: result.probed,
          hits: result.hits.length,
          errors: result.errors.length,
          nextCursor: result.nextCursor,
        };
        log(
          `IL registry: ${result.names} name(s) checked · ${result.hits.length} hit(s) · next cursor ${result.nextCursor}`,
        );
      } catch (error) {
        warn(`IL registry sweep skipped: ${(error as Error).message}`);
      }
    }

    if (code === "US" && options.usBackfillOnly) {
      const usRegistrySweepFn = options.usRegistrySweep ?? sweepUsRegistries;
      try {
        const result = await usRegistrySweepFn({
          db: catalog,
          skip,
          ...(options.usRegistryWindowRows
            ? { limit: options.usRegistryWindowRows }
            : {}),
          discover: async (request) =>
            discoverFromList({
              names: request.names,
              limit: request.limit,
            }),
          now: () => now().toISOString(),
        });
        if (result.cycleComplete) {
          setCatalogMeta(catalog, "us_backfill_completed_at", at);
        }
        usRegistrySweepSummary = {
          source: result.source,
          fetched: result.fetched,
          names: result.names,
          probed: result.probed,
          hits: result.hits,
          errors: result.errors.length,
          cycleComplete: result.cycleComplete,
          cursor: result.cursor,
        };
        log(
          `US registry${result.source ? ` (${result.source})` : ""}: ${result.names} name(s) checked · ${result.hits} hit(s)`,
        );
      } catch (error) {
        warn(`US registry sweep skipped: ${(error as Error).message}`);
      }
    }

    if (code === "US" && !options.usBackfillOnly) {
      const usSweepFn = options.usSweep ?? sweepUsaSpending;
      try {
        const result = await usSweepFn({
          db: catalog,
          skip,
          discover: async (request) =>
            discoverFromList({
              names: request.names,
              limit: request.limit,
            }),
          now: () => now().toISOString(),
        });
        usSweepSummary = {
          segments: result.segments,
          fetched: result.fetched,
          names: result.names,
          probed: result.probed,
          hits: result.hits,
          errors: result.errors.length,
        };
        log(
          `US free seeds: ${result.segments} segment(s) · ${result.names} name(s) checked · ${result.hits} hit(s)`,
        );
      } catch (error) {
        warn(`US free seed sweep skipped: ${(error as Error).message}`);
      }
    }

    let classified = 0;
    const pending = unclassifiedCatalogBoards(catalog, code);
    const classifier = options.classify ?? (options.chatFn ? classifyBoardSegments : null);
    const modelReady = Boolean(options.classify || options.chatFn || provider());
    if (pending.length && modelReady) {
      const market = loadMarket();
      const evidenceFn = options.evidence ?? sampleBoardEvidence;
      try {
        const evidence = await evidenceFn(
          pending.map((board) => ({
            ats: board.ats,
            ident: board.ident,
            name: board.name,
            companyId: board.companyId,
          })),
          market,
        );
        const labels = options.classify
          ? await options.classify(evidence, {
              allowedSegments: market.segments,
              ...(options.chatFn ? { chatFn: options.chatFn } : {}),
            })
          : await classifyBoardSegments(evidence, {
              allowedSegments: market.segments,
              ...(options.chatFn ? { chatFn: options.chatFn } : {}),
            });
        const byKey = new Map<string, (typeof pending)[number]>(
          pending.map((board) => [`${board.ats}:${board.ident}`, board]),
        );
        for (const [key, segments] of labels) {
          const board = byKey.get(key);
          if (!board) continue;
          if (segments.length) {
            saveCompanySegments(catalog, board.companyId, segments, "llm", null, at);
            classified++;
          }
          markBoardClassified(catalog, board.ats, board.ident, "llm", at);
        }
      } catch (error) {
        warn(`segment classification skipped: ${(error as Error).message}`);
      }
    } else if (pending.length) {
      warn(`${pending.length} board(s) left unclassified: no model configured`);
    }

    const exportBoards = catalogBoards(catalog, code).map((board) => ({
      ats: board.ats,
      ident: board.ident,
      name: board.name,
      companyId: board.companyId,
      ...(board.token ? { token: board.token } : {}),
      ...(board.segments.length ? { segments: board.segments } : {}),
      ...(board.roles ? { roles: board.roles } : {}),
    }));
    if (!exportBoards.length) {
      throw new Error(`${code} index has no boards; refusing to publish an empty index`);
    }
    const index: CompanyIndex = {
      version: 2,
      builtAt: at,
      market: code,
      boards: exportBoards,
    };
    const payload = canonicalIndex(index);
    const signature = signIndex(index, options.privateKey);
    await verifyIndex(payload, signature, publicKey, { market: code });
    recordCatalogRun(catalog, code, {
      builtAt: at,
      boards: exportBoards.length,
      classified,
      sweep: sweepSummary,
      usSweep: usSweepSummary,
      usRegistrySweep: usRegistrySweepSummary,
    }, at);
    return { index, payload, signature, publicKey, boards: exportBoards.length, classified };
  } finally {
    db.close();
    catalog.close();
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
  }
}
