import { test } from "node:test";
import { selectedMarkets } from "../scripts/build-index.ts";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  canonicalIndex,
  parseIndex,
  selectServingBoards,
  MAX_BOARDS,
  MAX_INDEX_AGE_MS,
  type CompanyIndex,
} from "../src/index/schema.ts";
import { publicKeyFrom, signIndex } from "../src/index/sign.ts";
import { verifyIndex } from "../src/index/verify.ts";

const { privateKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const publicKey = publicKeyFrom(pem);

const index: CompanyIndex = {
  version: 2,
  builtAt: "2026-12-14T08:00:00.000Z",
  market: "IL",
  boards: [
    { ats: "lever", ident: "acme", name: "Acme", roles: 3 },
    { ats: "greenhouse", ident: "example", name: "Example" },
  ],
};

test("a signed index verifies", async () => {
  const payload = canonicalIndex(index);
  const signature = signIndex(index, pem);
  const verified = await verifyIndex(payload, signature, publicKey);
  assert.equal(verified.boards.length, 2);
});

test("a changed payload fails verification", async () => {
  const signature = signIndex(index, pem);
  const tampered = canonicalIndex(index).replace("Acme", "Evil Co");
  await assert.rejects(verifyIndex(tampered, signature, publicKey), /signature|unknown|platform|ident|name/i);
});

test("another key does not verify", async () => {
  const other = generateKeyPairSync("ed25519");
  const otherPem = other.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const signature = signIndex(index, otherPem);
  await assert.rejects(verifyIndex(canonicalIndex(index), signature, publicKey), /signature/i);
});

test("an index naming an unknown platform is refused", () => {
  assert.throws(
    () =>
      parseIndex({
        ...index,
        boards: [{ ats: "myspace", ident: "x", name: "X" }],
      }),
    /unknown platform/,
  );
});

test("an oversized index is refused", () => {
  const boards = Array.from({ length: MAX_BOARDS + 1 }, (_, i) => ({
    ats: "lever",
    ident: `c${i}`,
    name: `Company ${i}`,
  }));
  assert.throws(() => parseIndex({ ...index, boards }), /too large/);
});

test("serving selection caps by open roles deterministically", () => {
  const boards = [
    { ats: "lever", ident: "low", name: "Low", roles: 1 },
    { ats: "lever", ident: "high", name: "High", roles: 9 },
    { ats: "lever", ident: "mid", name: "Mid", roles: 4 },
  ];
  assert.deepEqual(
    selectServingBoards(boards, 2).map((board) => board.ident),
    ["high", "mid"],
  );
  assert.deepEqual(
    selectServingBoards(boards, 10).map((board) => board.ident),
    ["low", "high", "mid"],
    "under the cap the catalog order is preserved",
  );
});

test("a duplicate board is kept once", () => {
  const parsed = parseIndex({
    ...index,
    boards: [
      { ats: "lever", ident: "acme", name: "Acme" },
      { ats: "lever", ident: "acme", name: "Acme again" },
    ],
  });
  assert.equal(parsed.boards.length, 1);
});

test("the canonical form is stable regardless of order", () => {
  const reversed = { ...index, boards: [...index.boards].reverse() };
  assert.equal(canonicalIndex(reversed), canonicalIndex(index));
});

test("a signed index carries company ids and segments", async () => {
  const withSegments: CompanyIndex = {
    ...index,
    boards: [
      {
        ats: "lever",
        ident: "acme",
        name: "Acme",
        companyId: "il:acme",
        segments: ["tech", "finance"],
        roles: 3,
      },
    ],
  };
  const payload = canonicalIndex(withSegments);
  const verified = await verifyIndex(payload, signIndex(withSegments, pem), publicKey);
  assert.deepEqual(verified.boards[0], {
    ats: "lever",
    ident: "acme",
    name: "Acme",
    companyId: "il:acme",
    segments: ["finance", "tech"],
    roles: 3,
  });
  assert.equal(
    canonicalIndex({ ...withSegments, boards: [{ ...withSegments.boards[0], segments: ["finance", "tech", "tech"] }] }),
    payload,
    "canonical form sorts and deduplicates segments",
  );
});

test("an index naming an unknown segment is refused", () => {
  assert.throws(
    () =>
      parseIndex({
        ...index,
        boards: [{ ats: "lever", ident: "acme", name: "Acme", segments: ["space-mining"] }],
      }),
    /unknown segment/,
  );
});

test("a workday board is a valid index platform", async () => {
  const withWorkday = { ...index, boards: [{ ats: "workday", ident: "acme", name: "Acme" }] };
  const verified = await verifyIndex(
    canonicalIndex(withWorkday),
    signIndex(withWorkday, pem),
    publicKey,
  );
  assert.equal(verified.boards[0].ats, "workday");
});

test("an empty index is refused", () => {
  assert.throws(() => parseIndex({ ...index, boards: [] }), /no boards/);
});

test("an index for another market or too old is refused", async () => {
  const payload = canonicalIndex(index);
  const signature = signIndex(index, pem);
  await assert.rejects(
    verifyIndex(payload, signature, publicKey, { market: "US" }),
    /another market/,
  );
  await assert.rejects(
    verifyIndex(payload, signature, publicKey, {
      maxAgeMs: MAX_INDEX_AGE_MS,
      now: Date.parse(index.builtAt) + MAX_INDEX_AGE_MS + 1000,
    }),
    /too old/,
  );
  const ok = await verifyIndex(payload, signature, publicKey, {
    market: "IL",
    maxAgeMs: MAX_INDEX_AGE_MS,
    now: Date.parse(index.builtAt) + MAX_INDEX_AGE_MS - 1000,
  });
  assert.equal(ok.market, "IL");
});

test("a future-dated index is refused", async () => {
  const payload = canonicalIndex(index);
  const signature = signIndex(index, pem);
  await assert.rejects(
    verifyIndex(payload, signature, publicKey, {
      maxAgeMs: MAX_INDEX_AGE_MS,
      now: Date.parse(index.builtAt) - 25 * 60 * 60 * 1000,
    }),
    /future/,
  );
});

test("build-index selects one market per matrix job or all markets by default", () => {
  assert.deepEqual(selectedMarkets([], {}).map((market) => market.code), ["IL", "US"]);
  assert.deepEqual(selectedMarkets(["--market", "IL"], {}).map((market) => market.code), ["IL"]);
  assert.deepEqual(selectedMarkets(["--market=us"], {}).map((market) => market.code), ["US"]);
  assert.deepEqual(selectedMarkets([], { MARKET: "US" }).map((market) => market.code), ["US"]);
  assert.throws(() => selectedMarkets(["--market", "ZZ"], {}), /unknown market/);
});
