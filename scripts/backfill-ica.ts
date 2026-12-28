/**
 * Runs one bounded window of the open Israel Corporations Authority register.
 * The generic runner owns completion metadata, window clamping, artifact
 * writing and progress output; the sweep provider supplies the rest.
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

export interface IcaBackfillOptions {
  statePath: string;
  privateKey: string;
  configuredPublicKey?: string;
  targetPath?: string;
  windowRows?: number;
  build?: (options: BuildMarketOptions) => Promise<BuildMarketResult>;
  env?: Record<string, string | undefined>;
}

export const DEFAULT_ICA_BACKFILL_WINDOW = 16_000;

export interface IcaBackfillResult {
  skipped: boolean;
  reason?: string;
  boards?: number;
  classified?: number;
  complete: boolean;
  advanced: boolean;
  cursor: number;
}

export function formatIcaBackfillOutputs(result: IcaBackfillResult): string {
  return formatBackfillOutputs(result);
}

export async function runIcaBackfill(
  options: IcaBackfillOptions,
): Promise<IcaBackfillResult> {
  const optionsWithDefault: BackfillWindowOptions = {
    backfill: "ica",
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
  return { ...result, cursor: Number(result.cursor) };
}

async function main(): Promise<void> {
  await mainBackfill({
    backfill: "ica",
    label: "ICA",
    targetPath: resolve("dist/index-il.json"),
  });
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
