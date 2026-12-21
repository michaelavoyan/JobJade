/**
 * Builds the shared company index and signs it.
 *
 * Run by the `company-index` workflow once per market (one matrix job per
 * country), or locally for all markets. The build uses a throwaway runtime
 * config/database, while its normalized aggregation catalog lives in
 * AGGREGATION_STATE (a SQLite file; default out/aggregation/state.sqlite so
 * local runs keep their sweep cursor and segment labels between runs).
 *
 * Required: INDEX_SIGNING_KEY (Ed25519 private key, PEM).
 * Optional: SERPER_API_KEY for the Israeli market sweep; OPENCODE_API_KEY and
 * LLM_MODEL for segment classification. Without a model, new boards stay
 * unclassified and are kept in the directory without a segment filter.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildMarketIndex } from "../src/engine/aggregation/build.ts";

export const MARKETS = [
  { code: "IL", file: "market.il.yaml" },
  { code: "US", file: "market.us.yaml" },
] as const;

export type IndexMarket = (typeof MARKETS)[number];

/** `--market IL` / `--market=IL` / MARKET=IL selects one market; default is all. */
export function selectedMarkets(
  args: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): IndexMarket[] {
  let requested: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--market") requested = args[i + 1];
    else if (args[i].startsWith("--market=")) requested = args[i].slice("--market=".length);
  }
  requested = requested ?? env.MARKET ?? env.INDEX_MARKET;
  if (!requested?.trim()) return [...MARKETS];
  const code = requested.trim().toUpperCase();
  const market = MARKETS.find((entry) => entry.code === code);
  if (!market) {
    throw new Error(
      `unknown market "${requested}". Available: ${MARKETS.map((entry) => entry.code).join(", ")}`,
    );
  }
  return [market];
}

async function main(): Promise<void> {
  const privateKey = process.env.INDEX_SIGNING_KEY ?? "";
  if (!privateKey) throw new Error("INDEX_SIGNING_KEY is required");
  const statePath = resolve(
    process.env.AGGREGATION_STATE ?? "out/aggregation/state.sqlite",
  );
  mkdirSync(resolve("dist"), { recursive: true });

  for (const market of selectedMarkets()) {
    const result = await buildMarketIndex({
      market,
      privateKey,
      ...(process.env.INDEX_PUBLIC_KEY
        ? { configuredPublicKey: process.env.INDEX_PUBLIC_KEY }
        : {}),
      statePath,
    });
    const target = `dist/index-${market.code.toLowerCase()}.json`;
    writeFileSync(target, `${JSON.stringify({ payload: result.payload, signature: result.signature })}\n`);
    console.log(
      `index ${market.code}: ${result.boards} board(s), ${result.classified} classified, signed → ${target}`,
    );
    if (market.code === "IL") console.log(`public key: ${result.publicKey}`);
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
