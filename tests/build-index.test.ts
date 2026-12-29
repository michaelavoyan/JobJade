import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Db } from "../src/storage/db.ts";
import { listBoards, open, upsertBoards } from "../src/storage/db.ts";
import { canonicalIndex, type CompanyIndex } from "../src/index/schema.ts";
import { signIndex } from "../src/index/sign.ts";
import { verifyIndex } from "../src/index/verify.ts";
import {
  catalogBoards,
  getCatalogMeta,
  openCatalog,
  recordCatalogBoards,
} from "../src/engine/aggregation/catalog.ts";
import { buildMarketIndex } from "../src/engine/aggregation/build.ts";
import { selectServingBoards } from "../src/engine/aggregation/serving.ts";
import { aggregationSweeps } from "../src/engine/aggregation/sweeps.ts";

const { privateKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

const emptyUsSweep = async () => ({
  segments: 0,
  fetched: 0,
  names: 0,
  probed: 0,
  hits: 0,
  errors: [],
  next: {},
});

test("a market build signs a v2 catalog, classifies new boards and persists state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    const result = await buildMarketIndex({
      market: { code: "US", file: "market.us.yaml" },
      privateKey: pem,
      statePath,
      fetchIndex: async () => null,
      sweeps: aggregationSweeps({ usAspending: emptyUsSweep }),
      runScan: async (db: Db) => {
        upsertBoards(db, [{ ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 4 }]);
        return { added: 1, matchedRoles: 0, seconds: 0.1 };
      },
      evidence: async (boards) =>
        boards.map((board) => ({
          key: `${board.ats}:${board.ident}`,
          name: board.name,
          titles: ["Software Engineer", "Account Executive"],
        })),
      classify: async () =>
        new Map([["greenhouse:acme", ["tech"]]]),
      now: () => new Date("2026-12-21T08:00:00.000Z"),
    });

    assert.equal(result.index.version, 2);
    assert.equal(result.index.builtAt, "2026-12-21T08:00:00.000Z");
    assert.deepEqual(result.index.boards, [
      {
        ats: "greenhouse",
        ident: "acme",
        name: "Acme",
        companyId: "us:acme",
        segments: ["tech"],
        roles: 4,
      },
    ]);
    const verified = await verifyIndex(result.payload, result.signature, result.publicKey, {
      market: "US",
    });
    assert.equal(verified.boards[0].segments?.[0], "tech");

    const persisted = openCatalog(statePath);
    try {
      assert.deepEqual(catalogBoards(persisted, "US")[0].segments, ["tech"]);
    } finally {
      persisted.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("serving selection caps by open roles with code-unit tie breaks", () => {
  const boards = [
    { ats: "lever", ident: "low", name: "Low", roles: 1 },
    { ats: "lever", ident: "high", name: "High", roles: 9 },
    { ats: "lever", ident: "mid", name: "Mid", roles: 4 },
    { ats: "lever", ident: "Zed", name: "Tie A", roles: 4 },
    { ats: "lever", ident: "alpha", name: "Tie B", roles: 4 },
  ];
  assert.deepEqual(
    selectServingBoards(boards, 3).map((board) => board.ident),
    ["high", "Zed", "alpha"],
    "ties use locale-independent code-unit order",
  );
  assert.deepEqual(
    selectServingBoards(boards, 10).map((board) => board.ident),
    ["low", "high", "mid", "Zed", "alpha"],
    "under the cap the catalog order is preserved",
  );
});

test("a build over the serving cap keeps the catalog and signs the highest-value boards", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    const warnings: string[] = [];
    const result = await buildMarketIndex({
      market: { code: "US", file: "market.us.yaml" },
      privateKey: pem,
      statePath,
      maxBoards: 2,
      fetchIndex: async () => null,
      sweeps: aggregationSweeps({ usAspending: emptyUsSweep }),
      runScan: async (db: Db) => {
        upsertBoards(db, [
          { ats: "greenhouse", ident: "small", name: "Small Co", openRoles: 1 },
          { ats: "greenhouse", ident: "big", name: "Big Co", openRoles: 9 },
          { ats: "greenhouse", ident: "mid", name: "Mid Co", openRoles: 4 },
        ]);
        return { added: 3, matchedRoles: 0, seconds: 0.1 };
      },
      evidence: async (boards) =>
        boards.map((board) => ({
          key: `${board.ats}:${board.ident}`,
          name: board.name,
          titles: [],
        })),
      classify: async () => new Map(),
      warn: (message) => warnings.push(message),
      now: () => new Date("2026-12-21T08:00:00.000Z"),
    });
    assert.deepEqual(
      result.index.boards.map((board) => board.ident),
      ["big", "mid"],
      "the signed snapshot contains the highest-role boards",
    );
    const verified = await verifyIndex(result.payload, result.signature, result.publicKey, {
      market: "US",
    });
    assert.equal(verified.boards.length, 2);
    assert.ok(warnings.some((message) => /capped at 2 of 3/.test(message)));
    const persisted = openCatalog(statePath);
    try {
      assert.equal(catalogBoards(persisted, "US").length, 3, "the full catalog keeps every board");
    } finally {
      persisted.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fresh catalog is seeded from the previous signed index before scanning", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    const previous: CompanyIndex = {
      version: 2,
      builtAt: "2026-12-20T08:00:00.000Z",
      market: "US",
      boards: [
        {
          ats: "lever",
          ident: "existing",
          name: "Existing Co",
          companyId: "us:existingco",
          segments: ["food"],
          roles: 2,
        },
      ],
    };
    let classifiedKeys: string[] = [];
    const result = await buildMarketIndex({
      market: { code: "US", file: "market.us.yaml" },
      privateKey: pem,
      statePath,
      fetchIndex: async () => ({
        payload: canonicalIndex(previous),
        signature: signIndex(previous, pem),
      }),
      sweeps: aggregationSweeps({ usAspending: emptyUsSweep }),
      runScan: async (db: Db) => {
        upsertBoards(db, [{ ats: "greenhouse", ident: "newco", name: "New Co", openRoles: 1 }]);
        assert.ok(
          listBoards(db).some((board) => board.ident === "existing"),
          "the previous boards are present in the runtime directory",
        );
        return { added: 1, matchedRoles: 0, seconds: 0.1 };
      },
      evidence: async (boards) =>
        boards.map((board) => ({
          key: `${board.ats}:${board.ident}`,
          name: board.name,
          titles: [],
        })),
      classify: async (evidence) => {
        classifiedKeys = evidence.map((item) => item.key);
        return new Map([["greenhouse:newco", ["fintech"].includes("fintech") ? ["finance"] : []]]);
      },
      now: () => new Date("2026-12-21T08:00:00.000Z"),
    });

    assert.deepEqual(classifiedKeys, ["greenhouse:newco"], "already classified boards are not reclassified");
    assert.deepEqual(
      result.index.boards.map((board) => [board.ident, board.segments]),
      [
        ["newco", ["finance"]],
        ["existing", ["food"]],
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the US build runs the USAspending sweep and keeps its segment labels", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    let swept = false;
    const result = await buildMarketIndex({
      market: { code: "US", file: "market.us.yaml" },
      privateKey: pem,
      statePath,
      fetchIndex: async () => null,
      runScan: async (db: Db) => {
        upsertBoards(db, [{ ats: "greenhouse", ident: "wiki", name: "Wiki Co" }]);
        return { added: 1, matchedRoles: 0, seconds: 0.1 };
      },
      sweeps: aggregationSweeps({ usAspending: async ({ db }) => {
        swept = true;
        recordCatalogBoards(db, "US", [
          { ats: "lever", ident: "foodco", name: "Food Co", openRoles: 3 },
        ]);
        const { addCompanySegments } = await import("../src/engine/aggregation/catalog.ts");
        addCompanySegments(db, "us:foodco", ["food"], "usaspending");
        return {
          segments: 1,
          fetched: 2,
          names: 1,
          probed: 1,
          hits: 1,
          errors: [],
          next: { food: 2 },
        };
      } }),
      classify: async () => new Map([["greenhouse:wiki", ["tech"]]]),
      now: () => new Date("2026-12-22T08:00:00.000Z"),
    });

    assert.equal(swept, true);
    assert.deepEqual(
      result.index.boards.map((board) => [board.ident, board.segments]),
      [
        ["wiki", ["tech"]],
        ["foodco", ["food"]],
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Israeli build runs the bounded registry sweep into the catalog", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    let swept = false;
    const result = await buildMarketIndex({
      market: { code: "IL", file: "market.il.yaml" },
      privateKey: pem,
      statePath,
      seedBoards: [],
      fetchIndex: async () => null,
      runScan: async (db: Db) => {
        upsertBoards(db, [{ ats: "greenhouse", ident: "hitech", name: "HiTech", segments: ["tech"] }]);
        return { added: 1, matchedRoles: 0, seconds: 0.1 };
      },
      sweeps: aggregationSweeps({ israelRegistry: async ({ db }) => {
        swept = true;
        recordCatalogBoards(db, "IL", [
          { ats: "lever", ident: "registryco", name: "Registry Co", openRoles: 2 },
        ]);
        return {
          total: 400000,
          offset: 0,
          names: 1,
          probed: 1,
          hits: [{ name: "Registry Co", source: "lever", ident: "registryco", openRoles: 2 }],
          errors: [],
          nextCursor: 32000,
          cycleComplete: false,
        };
      } }),
      classify: async () => new Map(),
      now: () => new Date("2026-12-21T08:00:00.000Z"),
    });

    assert.equal(swept, true);
    assert.deepEqual(
      result.index.boards.map((board) => board.ident).sort(),
      ["hitech", "registryco"],
    );
    assert.deepEqual(
      result.index.boards.find((board) => board.ident === "hitech")?.segments,
      ["tech"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an ica-only build skips the market scan and records cycle completion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    let scanned = false;
    const result = await buildMarketIndex({
      market: { code: "IL", file: "market.il.yaml" },
      privateKey: pem,
      statePath,
      seedBoards: [],
      fetchIndex: async () => null,
      backfill: "ica",
      runScan: async () => {
        scanned = true;
        return { added: 99, matchedRoles: 0, seconds: 1 };
      },
      windowRows: 16000,
      sweeps: aggregationSweeps({ israelRegistry: async ({ db, limit }) => {
        assert.equal(limit, 16000, "the backfill window override reaches the sweep");
        recordCatalogBoards(db, "IL", [
          { ats: "greenhouse", ident: "backfillco", name: "Backfill Co", openRoles: 2 },
        ]);
        return {
          total: 400000,
          offset: 384000,
          names: 1,
          probed: 1,
          hits: [{ name: "Backfill Co", source: "greenhouse", ident: "backfillco", openRoles: 2 }],
          errors: [],
          nextCursor: 0,
          cycleComplete: true,
        };
      } }),
      classify: async () => new Map(),
      now: () => new Date("2026-12-22T09:00:00.000Z"),
    });

    assert.equal(scanned, false, "backfill skips the market scan");
    assert.deepEqual(result.index.boards.map((board) => board.ident), ["backfillco"]);
    assert.equal(
      getCatalogMeta(openCatalog(statePath), "ica_backfill_completed_at"),
      "2026-12-22T09:00:00.000Z",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a US backfill-only build skips scan and USAspending and records registry completion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    let scanned = false;
    let usaSpending = false;
    const result = await buildMarketIndex({
      market: { code: "US", file: "market.us.yaml" },
      privateKey: pem,
      statePath,
      fetchIndex: async () => null,
      backfill: "us",
      runScan: async () => {
        scanned = true;
        return { added: 99, matchedRoles: 0, seconds: 1 };
      },
      windowRows: 16000,
      sweeps: aggregationSweeps({
        usAspending: async () => {
          usaSpending = true;
          return { segments: 0, fetched: 0, names: 0, probed: 0, hits: 0, errors: [], next: {} };
        },
        usRegistries: async ({ db, limit }) => {
          assert.equal(limit, 16000, "the US registry window override reaches the sweep");
          recordCatalogBoards(db, "US", [
            { ats: "greenhouse", ident: "usbackfillco", name: "US Backfill Co", openRoles: 2 },
          ]);
          return {
            source: "ny_corporations",
            fetched: 16000,
            names: 1,
            probed: 1,
            hits: 1,
            errors: [],
            cycleComplete: true,
            cursor: "ny_corporations=done,tx_franchise=done",
          };
        },
      }),
      classify: async () => new Map(),
      now: () => new Date("2026-12-23T09:00:00.000Z"),
    });

    assert.equal(scanned, false, "US backfill skips the market scan");
    assert.equal(usaSpending, false, "US backfill skips the weekly USAspending sweep");
    assert.deepEqual(result.index.boards.map((board) => board.ident), ["usbackfillco"]);
    assert.equal(
      getCatalogMeta(openCatalog(statePath), "us_backfill_completed_at"),
      "2026-12-23T09:00:00.000Z",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("US backfill over the serving cap still advances state and logs served and catalog counts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-test-"));
  const statePath = join(dir, "state.sqlite");
  try {
    const warnings: string[] = [];
    const result = await buildMarketIndex({
      market: { code: "US", file: "market.us.yaml" },
      privateKey: pem,
      statePath,
      fetchIndex: async () => null,
      backfill: "us",
      maxBoards: 2,
      runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0 }),
      sweeps: aggregationSweeps({
        usRegistries: async ({ db }) => {
          recordCatalogBoards(db, "US", [
            { ats: "greenhouse", ident: "small", name: "Small Co", openRoles: 1 },
            { ats: "greenhouse", ident: "big", name: "Big Co", openRoles: 9 },
            { ats: "greenhouse", ident: "mid", name: "Mid Co", openRoles: 4 },
          ]);
          return {
            source: "ny_corporations",
            fetched: 16000,
            names: 3,
            probed: 3,
            hits: 3,
            errors: [],
            cycleComplete: true,
            cursor: "ny_corporations=done,tx_franchise=done",
          };
        },
      }),
      classify: async () => new Map(),
      warn: (message) => warnings.push(message),
      now: () => new Date("2026-12-23T09:00:00.000Z"),
    });
    assert.deepEqual(result.index.boards.map((board) => board.ident), ["big", "mid"]);
    assert.equal(result.boards, 2);
    assert.equal(result.catalogBoards, 3);
    const verified = await verifyIndex(result.payload, result.signature, result.publicKey, {
      market: "US",
    });
    assert.equal(verified.boards.length, 2);
    assert.ok(warnings.some((message) => /capped at 2 of 3/.test(message)));
    const catalog = openCatalog(statePath);
    try {
      assert.equal(catalogBoards(catalog, "US").length, 3, "all discovered boards stay in the catalog");
      assert.equal(
        getCatalogMeta(catalog, "us_backfill_completed_at"),
        "2026-12-23T09:00:00.000Z",
        "backfill completion still advances",
      );
      const row = catalog
        .prepare("SELECT summary FROM run_log WHERE country = 'US' ORDER BY rowid DESC LIMIT 1")
        .get() as { summary: string };
      const summary = JSON.parse(row.summary) as { boards: number; catalogBoards: number };
      assert.equal(summary.boards, 2, "run log records served boards");
      assert.equal(summary.catalogBoards, 3, "run log records full catalog count");
    } finally {
      catalog.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("curated Comeet and Workday seeds enter the signed index with their public locators", async () => {
  let evidenceBoards: string[] = [];
  const result = await buildMarketIndex({
    market: { code: "IL", file: "market.il.yaml" },
    privateKey: pem,
    fetchIndex: async () => null,
    seedBoards: [
      { ats: "comeet", ident: "38.00A", name: "Example Telecom", token: "PUBLIC-TOKEN" },
      { ats: "workday", ident: "example.wd5.myworkdayjobs.com/ExampleCareers", name: "Example Corp" },
    ],
    runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0.1 }),
    sweeps: aggregationSweeps({ israelRegistry: async () => ({
      total: 0,
      offset: 0,
      names: 0,
      probed: 0,
      hits: [],
      errors: [],
      nextCursor: 0,
      cycleComplete: false,
    }) }),
    evidence: async (boards) => {
      evidenceBoards = boards.map((board) => `${board.ats}:${board.ident}`);
      return boards.map((board) => ({
        key: `${board.ats}:${board.ident}`,
        name: board.name,
        titles: [],
      }));
    },
    classify: async () => new Map(),
    now: () => new Date("2026-12-25T12:00:00.000Z"),
  });

  assert.deepEqual(evidenceBoards, [
    "comeet:38.00A",
    "workday:example.wd5.myworkdayjobs.com/ExampleCareers",
  ]);
  const comeet = result.index.boards.find((board) => board.ats === "comeet");
  const workday = result.index.boards.find((board) => board.ats === "workday");
  assert.equal(comeet?.token, "PUBLIC-TOKEN");
  assert.equal(workday?.ident, "example.wd5.myworkdayjobs.com/ExampleCareers");
  assert.equal(workday?.token, undefined);
  const verified = await verifyIndex(result.payload, result.signature, result.publicKey, {
    market: "IL",
  });
  assert.equal(verified.boards.find((board) => board.ats === "comeet")?.token, "PUBLIC-TOKEN");
});

test("a definitely unhealthy seed is skipped during a verified build", async () => {
  const warnings: string[] = [];
  const result = await buildMarketIndex({
    market: { code: "IL", file: "market.il.yaml" },
    privateKey: pem,
    fetchIndex: async () => null,
    seedBoards: [
      { ats: "comeet", ident: "38.00A", name: "Example Telecom", token: "PUBLIC-TOKEN" },
      { ats: "workday", ident: "gone.wd1.myworkdayjobs.com/Site", name: "Gone" },
    ],
    verifySeeds: true,
    seedHealth: async () => ({
      total: 2,
      healthy: 1,
      unhealthy: 1,
      entries: [
        { ats: "comeet", ident: "38.00A", name: "Example Telecom", ok: true, roles: 5 },
        {
          ats: "workday",
          ident: "gone.wd1.myworkdayjobs.com/Site",
          name: "Gone",
          ok: false,
          status: 404,
          error: "HTTP 404",
        },
      ],
    }),
    runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0.1 }),
    sweeps: aggregationSweeps({ israelRegistry: async () => ({
      total: 0,
      offset: 0,
      names: 0,
      probed: 0,
      hits: [],
      errors: [],
      nextCursor: 0,
      cycleComplete: false,
    }) }),
    classify: async () => new Map(),
    warn: (message) => warnings.push(message),
    now: () => new Date("2026-12-25T12:00:00.000Z"),
  });
  assert.deepEqual(result.index.boards.map((board) => `${board.ats}:${board.ident}`), [
    "comeet:38.00A",
  ]);
  assert.match(warnings.join(" "), /seed skipped: workday:gone\.wd1\.myworkdayjobs\.com\/Site/);
});

test("a valid zero-role seed stays in a verified build", async () => {
  const warnings: string[] = [];
  const result = await buildMarketIndex({
    market: { code: "IL", file: "market.il.yaml" },
    privateKey: pem,
    fetchIndex: async () => null,
    seedBoards: [
      { ats: "workday", ident: "example.wd1.myworkdayjobs.com/ExampleCareers", name: "Example Name" },
    ],
    verifySeeds: true,
    seedHealth: async () => ({
      total: 1,
      healthy: 1,
      unhealthy: 0,
      entries: [
        {
          ats: "workday",
          ident: "example.wd1.myworkdayjobs.com/ExampleCareers",
          name: "Example Name",
          ok: true,
          roles: 0,
          totalRoles: 12,
        },
      ],
    }),
    runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0.1 }),
    sweeps: aggregationSweeps({ israelRegistry: async () => ({
      total: 0,
      offset: 0,
      names: 0,
      probed: 0,
      hits: [],
      errors: [],
      nextCursor: 0,
      cycleComplete: false,
    }) }),
    classify: async () => new Map(),
    warn: (message) => warnings.push(message),
    now: () => new Date("2026-12-26T12:00:00.000Z"),
  });
  assert.deepEqual(result.index.boards.map((board) => `${board.ats}:${board.ident}`), [
    "workday:example.wd1.myworkdayjobs.com/ExampleCareers",
  ]);
  assert.doesNotMatch(warnings.join(" "), /seed skipped/);
});

test("the default remote index fetch uses the published origin and a 20s timeout", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-build-fetch-test-"));
  try {
    const previous: CompanyIndex = {
      version: 2,
      builtAt: "2026-12-20T08:00:00.000Z",
      market: "US",
      boards: [
        {
          ats: "lever",
          ident: "existing",
          name: "Existing Co",
          segments: ["food"],
          roles: 2,
        },
      ],
    };
    let seenUrl = "";
    let seenTimeout: number | undefined;
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      seenTimeout = ms;
      return realTimeout(ms);
    });
    t.mock.method(
      globalThis,
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        assert.ok(init?.signal instanceof AbortSignal);
        return new Response(
          JSON.stringify({
            payload: canonicalIndex(previous),
            signature: signIndex(previous, pem),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );
    const result = await buildMarketIndex({
      market: { code: "US", file: "market.us.yaml" },
      privateKey: pem,
      seedBoards: [],
      runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0 }),
      sweeps: aggregationSweeps({ usAspending: emptyUsSweep }),
      classify: async () => new Map(),
      now: () => new Date("2026-12-21T08:00:00.000Z"),
    });
    assert.equal(seenUrl, "https://jobjade.com/api/companies?market=US");
    assert.equal(seenTimeout, 20_000);
    assert.ok(result.index.boards.some((board) => board.ident === "existing"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
