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
import { provider } from "../score/llm.ts";
import {
  canonicalIndex,
  MAX_BOARDS,
  type CompanyIndex,
  type IndexBoard,
} from "../../index/schema.ts";
import { selectServingBoards } from "./serving.ts";
import { publicKeyFrom, signIndex } from "../../index/sign.ts";
import { verifyIndex } from "../../index/verify.ts";
import { fetchPublishedIndex } from "../index-sync.ts";
import { CANONICAL_ORIGIN } from "../../shared/seo-routes.ts";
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
  type CatalogDb,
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
import { AGGREGATION_SWEEPS, type SweepProvider } from "./sweeps.ts";
import type { SweepContext } from "./sweep-provider.ts";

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
  /** Template directory; defaults to the repository templates/. */
  templatesRoot?: string;
  /** Override curated board seeds; default loads seeds/<market>-boards.json. */
  seedBoards?: CatalogBoardInput[];
  /** Verify live seed endpoints before recording (default true for auto-loaded seeds). */
  verifySeeds?: boolean;
  /** Injectable seed health checker for tests. */
  seedHealth?: (market: string) => Promise<SeedHealthReport>;
  /** Generic backfill selector matching the market's aggregation.backfill and registry entry. */
  backfill?: string;
  /** Override the provider window size for bounded backfill runs (max 32,000). */
  windowRows?: number;
  /** Override the signed serving snapshot cap (defaults to MAX_BOARDS). */
  maxBoards?: number;
  /** Override or add sweep registry entries (defaults merge built-in providers). */
  sweeps?: Readonly<Record<string, SweepProvider>>;
  fetchIndex?: (market: string) => Promise<{ payload: string; signature: string } | null>;
  runScan?: typeof runScan;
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
  /** Full catalog board count before the serving snapshot cap. */
  catalogBoards?: number;
  classified: number;
}

const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const BUILD_INDEX_FETCH_TIMEOUT_MS = 20_000;

export async function buildMarketIndex(options: BuildMarketOptions): Promise<BuildMarketResult> {
  const code = options.market.code.toUpperCase();
  const log = options.log ?? ((message: string) => console.log(message));
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const now = options.now ?? (() => new Date());
  const at = now().toISOString();
  const publicKey = publicKeyFrom(options.privateKey);
  if (options.configuredPublicKey && options.configuredPublicKey !== publicKey) {
    throw new Error("INDEX_PUBLIC_KEY does not match INDEX_SIGNING_KEY");
  }

  const templatesRoot = options.templatesRoot ?? templatesDir();
  const dir = mkdtempSync(join(tmpdir(), `jobjade-index-${code.toLowerCase()}-`));
  const beforeDir = configDir();
  cpSync(join(templatesRoot, "profile.yaml"), join(dir, "profile.yaml"));
  cpSync(join(templatesRoot, options.market.file), join(dir, "market.yaml"));
  setConfigDir(dir);
  const catalog = openCatalog(options.statePath ?? ":memory:");
  const db = open();
  try {
    const marketConfig = loadMarket();
    const aggregation = marketConfig.aggregation ?? {};
    const backfill = options.backfill;
    const sweeps: Readonly<Record<string, SweepProvider>> = {
      ...AGGREGATION_SWEEPS,
      ...(options.sweeps ?? {}),
    };
    if (
      new Set(Object.values(sweeps).map((entry) => entry.summaryKey)).size !==
      Object.keys(sweeps).length
    ) {
      throw new Error("aggregation sweep summary keys must be unique");
    }
    if (backfill && aggregation.backfill !== backfill) {
      throw new Error(
        `backfill "${backfill}" is only supported for markets configured with that backfill`,
      );
    }
    const requestedSweep = backfill
      ? aggregation.backfill_sweep ?? aggregation.sweep
      : aggregation.sweep;
    const requestedEntry = requestedSweep ? sweeps[requestedSweep] : undefined;
    if (backfill) {
      if (!requestedSweep || !requestedEntry || requestedEntry.backfill?.id !== backfill) {
        throw new Error(`backfill "${backfill}" has no registered matching sweep`);
      }
      if (!requestedEntry.backfill.completionMetaKey) {
        throw new Error(`backfill "${backfill}" is missing completion metadata`);
      }
    }

    const existing = catalogBoards(catalog, code);
    if (!existing.length) {
      const fetchIndex =
        options.fetchIndex ??
        ((market: string) =>
          fetchPublishedIndex(market, {
            origin: CANONICAL_ORIGIN,
            timeoutMs: BUILD_INDEX_FETCH_TIMEOUT_MS,
          }));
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

    if (!backfill) {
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

    const summaries: Record<string, Record<string, unknown> | null> = Object.fromEntries(
      Object.values(sweeps).map((entry) => [entry.summaryKey, null]),
    );
    const skip = new Set([
      ...runtimeBoards.map((board) => keyOf(board.name)),
      ...[...attemptedNames(db)].map(keyOf),
    ]);
    const sweepName = requestedSweep;
    if (sweepName) {
      const entry = sweeps[sweepName];
      if (!entry) {
        warn(`aggregation sweep "${sweepName}" is not registered; skipped`);
      } else {
        try {
          const output = await entry.run({
            catalog,
            skip,
            now,
            ...(options.windowRows ? { windowRows: options.windowRows } : {}),
          });
          summaries[entry.summaryKey] = output.summary;
          log(output.message);
          if (backfill && output.complete && entry.backfill?.id === backfill) {
            setCatalogMeta(catalog, entry.backfill.completionMetaKey, at);
          }
        } catch (error) {
          warn(`${entry.label} sweep skipped: ${(error as Error).message}`);
        }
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

    const catalogBoardsForServing = catalogBoards(catalog, code);
    const candidates = catalogBoardsForServing.map((board) => ({
      ats: board.ats,
      ident: board.ident,
      name: board.name,
      companyId: board.companyId,
      ...(board.token ? { token: board.token } : {}),
      ...(board.segments.length ? { segments: board.segments } : {}),
      ...(board.roles ? { roles: board.roles } : {}),
    }));
    if (!candidates.length) {
      throw new Error(`${code} index has no boards; refusing to publish an empty index`);
    }
    const requestedLimit = options.maxBoards ?? MAX_BOARDS;
    const maxBoards = Number.isFinite(requestedLimit)
      ? Math.min(MAX_BOARDS, Math.max(1, Math.floor(requestedLimit)))
      : MAX_BOARDS;
    const exportBoards = selectServingBoards(candidates, maxBoards);
    if (exportBoards.length < candidates.length) {
      warn(
        `${code} serving index capped at ${exportBoards.length} of ${candidates.length} board(s); ` +
          "the full catalog remains in R2",
      );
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
      catalogBoards: candidates.length,
      classified,
      ...summaries,
    }, at);
    return {
      index,
      payload,
      signature,
      publicKey,
      boards: exportBoards.length,
      catalogBoards: candidates.length,
      classified,
    };
  } finally {
    db.close();
    catalog.close();
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
  }
}
