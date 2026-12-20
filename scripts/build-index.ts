/**
 * Builds the shared company index and signs it.
 *
 * Run by the `company-index` workflow once per market (one matrix job per
 * country), or locally for all markets. It uses a throwaway config directory
 * and database, so nothing personal and nothing from a contributor's machine
 * can end up in the index.
 *
 * Required: INDEX_SIGNING_KEY (Ed25519 private key, PEM).
 * Optional: SERPER_API_KEY for the Israeli market sweep; US discovery uses the
 * public Wikipedia technology-company categories and needs no search key.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { open, listBoards } from "../src/storage/db.ts";
import { runScan } from "../src/engine/pipeline.ts";
import { defaultOptions } from "../src/engine/run/types.ts";
import { setConfigDir } from "../src/engine/util.ts";
import { canonicalIndex, INDEX_VERSION, type CompanyIndex } from "../src/index/schema.ts";
import { publicKeyFrom, signIndex } from "../src/index/sign.ts";
import { verifyIndex } from "../src/index/verify.ts";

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

  for (const market of selectedMarkets()) {
    const dir = mkdtempSync(join(tmpdir(), `jobjade-index-${market.code.toLowerCase()}-`));
    mkdirSync(join(dir, "out"), { recursive: true });
    cpSync("templates/profile.yaml", join(dir, "profile.yaml"));
    cpSync(join("templates", market.file), join(dir, "market.yaml"));
    setConfigDir(dir);
    const db = open();
    try {
      let result: Awaited<ReturnType<typeof runScan>>;
      try {
        result = await runScan(db, {
          options: {
            ...defaultOptions("scan"),
            // US discovery uses the public company categories; IL may supplement
            // its directory with the optional search sweep when a key is present.
            discover: market.code === "IL" && Boolean(process.env.SERPER_API_KEY),
          },
        });
      } catch (error) {
        throw new Error(`${market.code} scan failed: ${(error as Error).message}`);
      }
      console.log(`${market.code} scan: +${result.added} board(s) in ${result.seconds}s`);

      const boards = listBoards(db, false).map((board) => ({
        ats: board.ats,
        ident: board.ident,
        name: board.name,
        ...(board.openRoles && board.openRoles > 0 ? { roles: board.openRoles } : {}),
      }));
      const index: CompanyIndex = {
        version: INDEX_VERSION,
        builtAt: new Date().toISOString(),
        market: market.code,
        boards,
      };
      if (!boards.length) {
        throw new Error(`${market.code} index has no boards; refusing to publish an empty index`);
      }
      const payload = canonicalIndex(index);
      const signature = signIndex(index, privateKey);
      const publicKey = publicKeyFrom(privateKey);
      if (process.env.INDEX_PUBLIC_KEY && process.env.INDEX_PUBLIC_KEY !== publicKey) {
        throw new Error("INDEX_PUBLIC_KEY does not match INDEX_SIGNING_KEY");
      }
      // Self-verify with the same code the browser uses before publishing.
      await verifyIndex(payload, signature, publicKey, { market: market.code });
      const target = `dist/index-${market.code.toLowerCase()}.json`;
      writeFileSync(target, `${JSON.stringify({ payload, signature })}\n`);
      console.log(`index ${market.code}: ${boards.length} board(s), signed → ${target}`);
      if (market.code === "IL") console.log(`public key: ${publicKey}`);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
