/**
 * Runs one bounded window of the open Israel Corporations Authority register.
 *
 * The self-chaining `ica-backfill` workflow restores
 * `out/aggregation/state.sqlite` from R2 and invokes this script until the full
 * active register has been covered once. `ica_backfill_completed_at` in the
 * catalog makes later runs a fast no-op. Each working run classifies newly
 * discovered boards, signs the IL index and writes `dist/index-il.json` for the
 * workflow to publish with the updated catalog state.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  getCatalogMeta,
  getSweepState,
  openCatalog,
} from "../src/engine/aggregation/catalog.ts";
import {
  buildMarketIndex,
  type BuildMarketOptions,
  type BuildMarketResult,
} from "../src/engine/aggregation/build.ts";

export interface IcaBackfillOptions {
  statePath: string;
  privateKey: string;
  configuredPublicKey?: string;
  targetPath?: string;
  /** Rows fetched from CKAN per run; defaults to 16,000 to stay under the timeout. */
  windowRows?: number;
  build?: (options: BuildMarketOptions) => Promise<BuildMarketResult>;
}

export const DEFAULT_ICA_BACKFILL_WINDOW = 16_000;

export interface IcaBackfillResult {
  skipped: boolean;
  reason?: string;
  boards?: number;
  classified?: number;
  /** True once the full active register has been covered once. */
  complete: boolean;
  /** True when this run moved the registry cursor. */
  advanced: boolean;
  /** Registry cursor stored in the catalog after this run. */
  cursor: number;
}

function catalogProgress(statePath: string): { completed: string | null; cursor: number } {
  const state = openCatalog(statePath);
  try {
    return {
      completed: getCatalogMeta(state, "ica_backfill_completed_at"),
      cursor: getSweepState(state, "IL", "ica_companies")?.cursor ?? 0,
    };
  } finally {
    state.close();
  }
}

export function formatIcaBackfillOutputs(result: IcaBackfillResult): string {
  return [
    `complete=${result.complete}`,
    `advanced=${result.advanced}`,
    `cursor=${result.cursor}`,
    "",
  ].join("\n");
}

export async function runIcaBackfill(
  options: IcaBackfillOptions,
): Promise<IcaBackfillResult> {
  const before = catalogProgress(options.statePath);
  if (before.completed) {
    return {
      skipped: true,
      reason: `ICA backfill already complete at ${before.completed}`,
      complete: true,
      advanced: false,
      cursor: before.cursor,
    };
  }

  const configuredWindow = options.windowRows ?? Number(process.env.ICA_BACKFILL_WINDOW ?? DEFAULT_ICA_BACKFILL_WINDOW);
  const windowRows = Number.isFinite(configuredWindow)
    ? Math.min(32_000, Math.max(1, Math.floor(configuredWindow)))
    : DEFAULT_ICA_BACKFILL_WINDOW;
  const build = options.build ?? buildMarketIndex;
  const result = await build({
    market: { code: "IL", file: "market.il.yaml" },
    privateKey: options.privateKey,
    ...(options.configuredPublicKey
      ? { configuredPublicKey: options.configuredPublicKey }
      : {}),
    statePath: options.statePath,
    icaOnly: true,
    icaWindowRows: windowRows,
  });
  const target = options.targetPath ?? "dist/index-il.json";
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
  const result = await runIcaBackfill({
    statePath,
    privateKey,
    ...(process.env.INDEX_PUBLIC_KEY ? { configuredPublicKey: process.env.INDEX_PUBLIC_KEY } : {}),
    targetPath: "dist/index-il.json",
  });
  if (result.skipped) console.log(result.reason);
  else {
    console.log(
      `ICA backfill window: ${result.boards} board(s), ${result.classified} classified → dist/index-il.json`,
    );
  }
  console.log(
    `ICA backfill progress: complete=${result.complete} advanced=${result.advanced} cursor=${result.cursor}`,
  );
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, formatIcaBackfillOutputs(result));
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
