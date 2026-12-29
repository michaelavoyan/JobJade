import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { backfillJob } from "../src/engine/aggregation/sweeps.ts";
import {
  getCatalogMeta,
  openCatalog,
  type CatalogDb,
} from "../src/engine/aggregation/catalog.ts";
import {
  buildMarketIndex,
  type BuildMarketOptions,
  type BuildMarketResult,
} from "../src/engine/aggregation/build.ts";

export interface BackfillWindowOptions {
  backfill: string;
  statePath: string;
  privateKey: string;
  configuredPublicKey?: string;
  targetPath?: string;
  windowRows?: number;
  build?: (options: BuildMarketOptions) => Promise<BuildMarketResult>;
  env?: Record<string, string | undefined>;
}

export interface BackfillWindowResult {
  skipped: boolean;
  reason?: string;
  boards?: number;
  catalogBoards?: number;
  classified?: number;
  complete: boolean;
  advanced: boolean;
  cursor: string | number;
}

function progress(
  statePath: string,
  completionMetaKey: string,
  readCursor: (db: CatalogDb) => string | number,
): { completed: string | null; cursor: string | number } {
  const state = openCatalog(statePath);
  try {
    return {
      completed: getCatalogMeta(state, completionMetaKey),
      cursor: readCursor(state),
    };
  } finally {
    state.close();
  }
}

export function formatBackfillOutputs(result: BackfillWindowResult): string {
  return [
    `complete=${result.complete}`,
    `advanced=${result.advanced}`,
    `cursor=${result.cursor}`,
    "",
  ].join("\n");
}

export async function runBackfillWindow(
  options: BackfillWindowOptions,
): Promise<BackfillWindowResult> {
  const job = backfillJob(options.backfill);
  const before = progress(options.statePath, job.completionMetaKey, job.readCursor);
  if (before.completed) {
    return {
      skipped: true,
      reason: `${job.id.toUpperCase()} backfill already complete at ${before.completed}`,
      complete: true,
      advanced: false,
      cursor: before.cursor,
    };
  }

  const env = options.env ?? process.env;
  const configuredWindow = options.windowRows ?? Number(env[job.envWindow] ?? job.defaultWindow);
  const windowRows = Number.isFinite(configuredWindow)
    ? Math.min(32_000, Math.max(1, Math.floor(configuredWindow)))
    : job.defaultWindow;
  const build = options.build ?? buildMarketIndex;
  const result = await build({
    market: job.market,
    privateKey: options.privateKey,
    ...(options.configuredPublicKey
      ? { configuredPublicKey: options.configuredPublicKey }
      : {}),
    statePath: options.statePath,
    backfill: options.backfill,
    windowRows,
  });
  const target = options.targetPath ?? job.targetPath;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify({ payload: result.payload, signature: result.signature })}\n`);
  const after = progress(options.statePath, job.completionMetaKey, job.readCursor);
  return {
    skipped: false,
    boards: result.boards,
    ...(result.catalogBoards !== undefined ? { catalogBoards: result.catalogBoards } : {}),
    classified: result.classified,
    complete: Boolean(after.completed),
    advanced: after.cursor !== before.cursor,
    cursor: after.cursor,
  };
}

export async function mainBackfill(config: {
  backfill: string;
  label: string;
  targetPath: string;
}): Promise<void> {
  const privateKey = process.env.INDEX_SIGNING_KEY ?? "";
  if (!privateKey) throw new Error("INDEX_SIGNING_KEY is required");
  const statePath = resolve(
    process.env.AGGREGATION_STATE ?? "out/aggregation/state.sqlite",
  );
  const result = await runBackfillWindow({
    backfill: config.backfill,
    statePath,
    privateKey,
    ...(process.env.INDEX_PUBLIC_KEY
      ? { configuredPublicKey: process.env.INDEX_PUBLIC_KEY }
      : {}),
    targetPath: config.targetPath,
  });
  if (result.skipped) console.log(result.reason);
  else {
    console.log(
      `${config.label} backfill window: ${result.boards} served board(s), ${result.catalogBoards ?? result.boards} catalog board(s), ${result.classified} classified → ${config.targetPath}`,
    );
  }
  console.log(
    `${config.label} backfill progress: complete=${result.complete} advanced=${result.advanced} cursor=${result.cursor}`,
  );
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, formatBackfillOutputs(result));
  }
}
