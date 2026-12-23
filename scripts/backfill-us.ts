/**
 * Runs one bounded window of the US state corporate registries.
 *
 * The self-chaining `us-backfill` workflow restores
 * `out/aggregation/state.sqlite` from R2 and invokes this script until every
 * active state registry source has been covered once. `us_backfill_completed_at`
 * in the catalog makes later runs a fast no-op. Each working run classifies
 * newly discovered boards, signs the US index and writes `dist/index-us.json`
 * for the workflow to publish with the updated catalog state.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  getCatalogMeta,
  openCatalog,
} from "../src/engine/aggregation/catalog.ts";
import {
  buildMarketIndex,
  type BuildMarketOptions,
  type BuildMarketResult,
} from "../src/engine/aggregation/build.ts";
import { usRegistryProgress } from "../src/engine/aggregation/us-registry.ts";

export interface UsBackfillOptions {
  statePath: string;
  privateKey: string;
  configuredPublicKey?: string;
  targetPath?: string;
  /** Registry rows fetched per run; defaults to 16,000 to stay under the timeout. */
  windowRows?: number;
  build?: (options: BuildMarketOptions) => Promise<BuildMarketResult>;
}

export const DEFAULT_US_BACKFILL_WINDOW = 16_000;

export interface UsBackfillResult {
  skipped: boolean;
  reason?: string;
  boards?: number;
  classified?: number;
  /** True once every configured state registry has been covered once. */
  complete: boolean;
  /** True when this run moved a registry cursor. */
  advanced: boolean;
  /** Compact per-source cursor state stored in the catalog after this run. */
  cursor: string;
}

function catalogProgress(statePath: string): { completed: string | null; cursor: string } {
  const state = openCatalog(statePath);
  try {
    return {
      completed: getCatalogMeta(state, "us_backfill_completed_at"),
      cursor: usRegistryProgress(state),
    };
  } finally {
    state.close();
  }
}

export function formatUsBackfillOutputs(result: UsBackfillResult): string {
  return [
    `complete=${result.complete}`,
    `advanced=${result.advanced}`,
    `cursor=${result.cursor}`,
    "",
  ].join("\n");
}

export async function runUsBackfill(
  options: UsBackfillOptions,
): Promise<UsBackfillResult> {
  const before = catalogProgress(options.statePath);
  if (before.completed) {
    return {
      skipped: true,
      reason: `US backfill already complete at ${before.completed}`,
      complete: true,
      advanced: false,
      cursor: before.cursor,
    };
  }

  const configuredWindow =
    options.windowRows ?? Number(process.env.US_BACKFILL_WINDOW ?? DEFAULT_US_BACKFILL_WINDOW);
  const windowRows = Number.isFinite(configuredWindow)
    ? Math.min(32_000, Math.max(1, Math.floor(configuredWindow)))
    : DEFAULT_US_BACKFILL_WINDOW;
  const build = options.build ?? buildMarketIndex;
  const result = await build({
    market: { code: "US", file: "market.us.yaml" },
    privateKey: options.privateKey,
    ...(options.configuredPublicKey
      ? { configuredPublicKey: options.configuredPublicKey }
      : {}),
    statePath: options.statePath,
    usBackfillOnly: true,
    usRegistryWindowRows: windowRows,
  });
  const target = options.targetPath ?? "dist/index-us.json";
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify({ payload: result.payload, signature: result.signature })}\n`);
  const after = catalogProgress(options.statePath);
  return {
    skipped: false,
    boards: result.boards,
    classified: result.classified,
    complete: Boolean(after.completed),
    advanced: after.cursor !== before.cursor,
    cursor: after.cursor,
  };
}

async function main(): Promise<void> {
  const privateKey = process.env.INDEX_SIGNING_KEY ?? "";
  if (!privateKey) throw new Error("INDEX_SIGNING_KEY is required");
  const statePath = resolve(
    process.env.AGGREGATION_STATE ?? "out/aggregation/state.sqlite",
  );
  const result = await runUsBackfill({
    statePath,
    privateKey,
    ...(process.env.INDEX_PUBLIC_KEY ? { configuredPublicKey: process.env.INDEX_PUBLIC_KEY } : {}),
    targetPath: "dist/index-us.json",
  });
  if (result.skipped) console.log(result.reason);
  else {
    console.log(
      `US backfill window: ${result.boards} board(s), ${result.classified} classified → dist/index-us.json`,
    );
  }
  console.log(
    `US backfill progress: complete=${result.complete} advanced=${result.advanced} cursor=${result.cursor}`,
  );
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, formatUsBackfillOutputs(result));
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
