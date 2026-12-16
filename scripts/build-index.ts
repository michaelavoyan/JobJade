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
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, listBoards } from "../src/storage/db.ts";
import { runScan } from "../src/engine/pipeline.ts";
import { defaultOptions } from "../src/engine/run/types.ts";
import { setConfigDir } from "../src/engine/util.ts";
import { canonicalIndex, INDEX_VERSION, type CompanyIndex } from "../src/index/schema.ts";
import { publicKeyFrom, signIndex } from "../src/index/sign.ts";
import { verifyIndex } from "../src/index/verify.ts";

const privateKey = process.env.INDEX_SIGNING_KEY ?? "";
if (!privateKey) throw new Error("INDEX_SIGNING_KEY is required");

const dir = mkdtempSync(join(tmpdir(), "jobjade-index-"));
mkdirSync(join(dir, "out"), { recursive: true });
cpSync("templates/profile.yaml", join(dir, "profile.yaml"));
cpSync("templates/market.il.yaml", join(dir, "market.yaml"));
setConfigDir(dir);

const db = open();
try {
  const result = await runScan(db, {
    options: {
      ...defaultOptions("scan"),
      discover: Boolean(process.env.SERPER_API_KEY),
    },
  });
  console.log(`scan: +${result.added} board(s) in ${result.seconds}s`);

  const boards = listBoards(db, false).map((board) => ({
    ats: board.ats,
    ident: board.ident,
    name: board.name,
    ...(board.openRoles && board.openRoles > 0 ? { roles: board.openRoles } : {}),
  }));
  const index: CompanyIndex = {
    version: INDEX_VERSION,
    builtAt: new Date().toISOString(),
    market: "IL",
    boards,
  };
  if (!boards.length) throw new Error("the index has no boards; refusing to publish an empty index");
  const payload = canonicalIndex(index);
  const signature = signIndex(index, privateKey);
  const publicKey = publicKeyFrom(privateKey);
  if (process.env.INDEX_PUBLIC_KEY && process.env.INDEX_PUBLIC_KEY !== publicKey) {
    throw new Error("INDEX_PUBLIC_KEY does not match INDEX_SIGNING_KEY");
  }
  // Self-verify with the same code the browser uses before publishing.
  await verifyIndex(payload, signature, publicKey);
  writeFileSync("dist/index.json", `${JSON.stringify({ payload, signature })}\n`);
  console.log(`index: ${boards.length} board(s), signed`);
  console.log(`public key: ${publicKey}`);
} finally {
  db.close();
}
