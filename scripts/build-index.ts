/**
 * Builds the shared company index and signs it.
 *
 * Run by the `company-index` workflow on a schedule. It uses a throwaway config
 * directory and database, so nothing personal and nothing from a contributor's
 * machine can end up in the index.
 *
 * Required: INDEX_SIGNING_KEY (Ed25519 private key, PEM).
 * Optional: SERPER_API_KEY for the market sweep; without it only the public
 * directory is probed.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, listBoards, upsertBoards } from "../src/storage/db.ts";
import { runScan } from "../src/engine/pipeline.ts";
import { defaultOptions } from "../src/engine/run/types.ts";
import {
  buildQueries,
  discoverCompanies,
  marketCities,
  parseBands,
  searchConfigured,
} from "../src/engine/discovery.ts";
import { loadMarket } from "../src/engine/config.ts";
import { setConfigDir } from "../src/engine/util.ts";
import { canonicalIndex, INDEX_VERSION, type CompanyIndex } from "../src/index/schema.ts";
import { publicKeyFrom, signIndex } from "../src/index/sign.ts";
import { verifyIndex } from "../src/index/verify.ts";

const privateKey = process.env.INDEX_SIGNING_KEY ?? "";
if (!privateKey) throw new Error("INDEX_SIGNING_KEY is required");

const MARKETS = [
  { code: "IL", file: "market.il.yaml" },
  { code: "US", file: "market.us.yaml" },
] as const;

for (const market of MARKETS) {
  const dir = mkdtempSync(join(tmpdir(), `jobjade-index-${market.code.toLowerCase()}-`));
  mkdirSync(join(dir, "out"), { recursive: true });
  cpSync("templates/profile.yaml", join(dir, "profile.yaml"));
  cpSync(join("templates", market.file), join(dir, "market.yaml"));
  setConfigDir(dir);
  const db = open();
  try {
    if (market.code === "US") {
      if (!searchConfigured()) {
        throw new Error("US index needs SERPER_API_KEY (or another search key) for discovery");
      }
      const config = loadMarket();
      const cities = marketCities(config);
      const queries = buildQueries(config, cities);
      console.log(`US discovery: ${queries.length} queries across ${cities.length} cities`);
      const found = await discoverCompanies({
        market: config,
        cities,
        bands: parseBands("1-20,21-100"),
        queries,
        maxQueries: queries.length,
      });
      if (found.errors.length) {
        console.log(`US discovery errors: ${found.errors.slice(0, 5).join(" | ")}`);
      }
      upsertBoards(
        db,
        found.boards.map((board) => ({
          ats: board.ats,
          ident: board.slug ?? board.uid!,
          token: board.token,
          name: board.name,
          openRoles: board.openRoles,
        })),
      );
      console.log(
        `US discovery: ${found.boards.length} board(s) from ${found.stats.queries} queries, ` +
          `${found.stats.candidates} candidates, ${found.stats.verified} verified`,
      );
    } else {
      const result = await runScan(db, {
        options: {
          ...defaultOptions("scan"),
          discover: Boolean(process.env.SERPER_API_KEY),
        },
      });
      console.log(`${market.code} scan: +${result.added} board(s) in ${result.seconds}s`);
    }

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
      if (market.code === "US") {
        console.log("US index has no boards; skipping US index (daily IL index still publishes)");
        continue;
      }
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
