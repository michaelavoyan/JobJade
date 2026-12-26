import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSeedBoards, seedFilePath } from "../src/engine/aggregation/seeds.ts";
import { canonicalIndex, parseIndex, type CompanyIndex } from "../src/index/schema.ts";
import { generateKeyPairSync } from "node:crypto";
import { publicKeyFrom, signIndex } from "../src/index/sign.ts";
import { verifyIndex } from "../src/index/verify.ts";
import { catalogBoards, openCatalog, recordCatalogBoards } from "../src/engine/aggregation/catalog.ts";

test("the IL seed file contains verified Comeet and Workday entries", () => {
  const seeds = loadSeedBoards("IL");
  assert.ok(seeds.length >= 20, `expected a useful seed list, got ${seeds.length}`);
  const comeet = seeds.filter((board) => board.ats === "comeet");
  const workday = seeds.filter((board) => board.ats === "workday");
  assert.ok(comeet.length >= 9);
  assert.ok(workday.length >= 10);
  assert.ok(comeet.every((board) => board.token && board.token.length > 10));
  assert.ok(workday.every((board) => /\.wd\d+\.myworkdayjobs\.com\/.+/.test(board.ident)));
  assert.equal(new Set(seeds.map((board) => `${board.ats}:${board.ident}`)).size, seeds.length);
  assert.equal(loadSeedBoards("US").length, 0);
  assert.ok(seedFilePath("IL").endsWith("seeds/il-boards.json"));
});

test("seed validation rejects malformed, duplicate or tokenless Comeet entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-seed-test-"));
  try {
    const file = join(dir, "boards.json");
    writeFileSync(file, JSON.stringify([{ ats: "comeet", ident: "38.00A", name: "Bad" }]));
    assert.throws(() => loadSeedBoards("IL", file), /comeet entry needs/);

    for (const bad of [
      "not-a-workday",
      "example.wd5.myworkdayjobs.com/..",
      "example.wd5.myworkdayjobs.com/a/b",
      "example.myworkdayjobs.com/Site",
    ]) {
      writeFileSync(file, JSON.stringify([{ ats: "workday", ident: bad, name: "Bad" }]));
      assert.throws(() => loadSeedBoards("IL", file), /host\/site/, bad);
    }

    writeFileSync(
      file,
      JSON.stringify([
        { ats: "workday", ident: "a.wd1.myworkdayjobs.com/Site", name: "A" },
        { ats: "workday", ident: "a.wd1.myworkdayjobs.com/Site", name: "A2" },
      ]),
    );
    assert.throws(() => loadSeedBoards("IL", file), /duplicate board/);

    for (const bad of ["bad slug", "-bad", "bad-", "a".repeat(64)]) {
      writeFileSync(file, JSON.stringify([{ ats: "hibob", ident: bad, name: "Bad" }]));
      assert.throws(() => loadSeedBoards("IL", file), /tenant slug/, bad);
    }

    writeFileSync(file, JSON.stringify([{ ats: "unknown", ident: "x", name: "X" }]));
    assert.throws(() => loadSeedBoards("IL", file), /unknown ats/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("catalog persists public board tokens and carries them into signed indexes", async () => {
  const db = openCatalog(":memory:");
  recordCatalogBoards(db, "IL", [
    { ats: "comeet", ident: "38.00A", name: "Example Telecom", token: "PUBLIC-TOKEN" },
  ]);
  assert.equal(catalogBoards(db, "IL")[0].token, "PUBLIC-TOKEN");

  const index: CompanyIndex = {
    version: 2,
    builtAt: "2026-12-25T12:00:00.000Z",
    market: "IL",
    boards: [
      {
        ats: "comeet",
        ident: "38.00A",
        name: "Example Telecom",
        companyId: "il:attisrael",
        token: "PUBLIC-TOKEN",
        segments: ["tech"],
        roles: 2,
      },
    ],
  };
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  assert.equal(parseIndex(index).boards[0].token, "PUBLIC-TOKEN");
  assert.match(canonicalIndex(index), /"token":"PUBLIC-TOKEN"/);
  const verified = await verifyIndex(
    canonicalIndex(index),
    signIndex(index, pem),
    publicKeyFrom(pem),
    { market: "IL" },
  );
  assert.equal(verified.boards[0].token, "PUBLIC-TOKEN");
});
