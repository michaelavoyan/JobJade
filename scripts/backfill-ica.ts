/**
 * Runs one bounded window of the open Israel Corporations Authority register.
 *
 * The hourly `ica-backfill` workflow restores `out/aggregation/state.sqlite`
 * from R2 and invokes this script until the full active register has been
 * covered once. `ica_backfill_completed_at` in the catalog makes later hourly
 * runs a fast no-op. Each working run classifies newly discovered boards,
 * signs the IL index and writes `dist/index-il.json` for the workflow to
 * publish with the updated catalog state.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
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
}

export async function runIcaBackfill(
  options: IcaBackfillOptions,
): Promise<IcaBackfillResult> {
  const state = openCatalog(options.statePath);
  let completed: string | null;
  try {
    completed = getCatalogMeta(state, "ica_backfill_completed_at");
  } finally {
    state.close();
  }
  if (completed) {
    return { skipped: true, reason: `ICA backfill already complete at ${completed}` };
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
  return { skipped: false, boards: result.boards, classified: result.classified };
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
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
