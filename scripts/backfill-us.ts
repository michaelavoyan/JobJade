/**
 * Runs one bounded window of the US state corporate registries through the
 * generic backfill runner; the sweep provider supplies metadata and cursor.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildMarketIndex,
  type BuildMarketOptions,
  type BuildMarketResult,
} from "../src/engine/aggregation/build.ts";
import {
  formatBackfillOutputs,
  mainBackfill,
  runBackfillWindow,
  type BackfillWindowOptions,
  type BackfillWindowResult,
} from "./backfill-runner.ts";

export interface UsBackfillOptions {
  statePath: string;
  privateKey: string;
  configuredPublicKey?: string;
  targetPath?: string;
  windowRows?: number;
  build?: (options: BuildMarketOptions) => Promise<BuildMarketResult>;
  env?: Record<string, string | undefined>;
}

export const DEFAULT_US_BACKFILL_WINDOW = 16_000;

export interface UsBackfillResult {
  skipped: boolean;
  reason?: string;
  boards?: number;
  classified?: number;
  complete: boolean;
  advanced: boolean;
  cursor: string;
}

export function formatUsBackfillOutputs(result: UsBackfillResult): string {
  return formatBackfillOutputs(result);
}

export async function runUsBackfill(
  options: UsBackfillOptions,
): Promise<UsBackfillResult> {
  const optionsWithDefault: BackfillWindowOptions = {
    backfill: "us",
    statePath: options.statePath,
    privateKey: options.privateKey,
    ...(options.configuredPublicKey
      ? { configuredPublicKey: options.configuredPublicKey }
      : {}),
    ...(options.targetPath ? { targetPath: options.targetPath } : {}),
    ...(options.windowRows !== undefined ? { windowRows: options.windowRows } : {}),
    ...(options.build ? { build: options.build } : {}),
    ...(options.env ? { env: options.env } : {}),
  };
  const result: BackfillWindowResult = await runBackfillWindow(optionsWithDefault);
  return { ...result, cursor: String(result.cursor) };
}

async function main(): Promise<void> {
  await mainBackfill({
    backfill: "us",
    label: "US",
    targetPath: resolve("dist/index-us.json"),
  });
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
