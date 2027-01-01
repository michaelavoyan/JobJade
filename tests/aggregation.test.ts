import { test } from "node:test";
import assert from "node:assert/strict";
import type { BoardHit } from "../src/engine/discover-list.ts";
import type { CompanyIndex } from "../src/index/schema.ts";
import {
  addCompanySegments,
  catalogBoards,
  getCatalogMeta,
  getSweepState,
  getDiscoverySource,
  markBoardClassified,
  mergeIndexIntoCatalog,
  openCatalog,
  recordCatalogBoards,
  saveCompanySegments,
  setCatalogMeta,
  setSweepState,
  unclassifiedCatalogBoards,
} from "../src/engine/aggregation/catalog.ts";
import { classifyBoardSegments } from "../src/engine/aggregation/classify.ts";
import { sampleBoardEvidence } from "../src/engine/aggregation/evidence.ts";
import { sweepIsraelRegistry } from "../src/engine/aggregation/sweep.ts";

test("the aggregation catalog stores companies, boards and segments", () => {
  const db = openCatalog(":memory:");
  recordCatalogBoards(
    db,
    "IL",
    [
      { ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 4 },
      { ats: "lever", ident: "foodco", name: "Food Co", openRoles: 2 },
      { ats: "ashby", ident: "newco", name: "New Co", openRoles: 1 },
    ],
    "2026-12-21T00:00:00.000Z",
  );
  const acme = catalogBoards(db, "IL").find((board) => board.ident === "acme")!;
  assert.equal(acme.companyId, "il:acme");
  assert.equal(acme.roles, 4);

  saveCompanySegments(db, "il:acme", ["tech", "finance"], "llm", 0.9, "2026-12-21T00:00:00.000Z");
  addCompanySegments(db, "il:acme", ["retail"], "usaspending", "2026-12-21T00:00:00.000Z");
  assert.deepEqual(
    addCompanySegments(db, "il:acme", ["Tech"], "other", "2026-12-21T00:00:00.000Z"),
    ["tech"],
    "adding labels is idempotent and preserves existing segments",
  );
  saveCompanySegments(db, "il:foodco", ["food"], "llm", 0.8, "2026-12-21T00:00:00.000Z");

  const boards = catalogBoards(db, "IL");
  assert.deepEqual(boards.find((board) => board.ident === "acme")?.segments, [
    "finance",
    "retail",
    "tech",
  ]);
  assert.deepEqual(boards.find((board) => board.ident === "foodco")?.segments, ["food"]);
  assert.deepEqual(unclassifiedCatalogBoards(db, "IL").map((board) => board.ident), ["newco"]);
  markBoardClassified(db, "ashby", "newco", "llm", "2026-12-21T00:00:00.000Z");
  assert.deepEqual(
    unclassifiedCatalogBoards(db, "IL"),
    [],
    "an explicit empty classification is cached and not asked again",
  );
});

test("merging a signed index carries segments forward and preserves them on rediscovery", () => {
  const previous: CompanyIndex = {
    version: 2,
    builtAt: "2026-12-20T00:00:00.000Z",
    market: "IL",
    boards: [
      { ats: "greenhouse", ident: "acme", name: "Acme", companyId: "il:acme", segments: ["tech"], roles: 4 },
    ],
  };
  const db = openCatalog(":memory:");
  mergeIndexIntoCatalog(db, previous, "2026-12-20T00:00:00.000Z");
  recordCatalogBoards(
    db,
    "IL",
    [{ ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 7 }],
    "2026-12-21T00:00:00.000Z",
  );
  const [board] = catalogBoards(db, "IL");
  assert.deepEqual(board, {
    ats: "greenhouse",
    ident: "acme",
    name: "Acme",
    companyId: "il:acme",
    segments: ["tech"],
    roles: 7,
  });
});

test("catalog metadata is persisted across opens", () => {
  const db = openCatalog(":memory:");
  assert.equal(getCatalogMeta(db, "ica_backfill_completed_at"), null);
  setCatalogMeta(db, "ica_backfill_completed_at", "2026-12-22T09:00:00.000Z");
  assert.equal(getCatalogMeta(db, "ica_backfill_completed_at"), "2026-12-22T09:00:00.000Z");
});

test("sweep state is per country and source", () => {
  const db = openCatalog(":memory:");
  assert.equal(getSweepState(db, "IL", "ica_companies"), null);
  setSweepState(db, "IL", "ica_companies", 32000, "2026-12-21T00:00:00.000Z");
  assert.deepEqual(getSweepState(db, "IL", "ica_companies"), {
    cursor: 32000,
    updatedAt: "2026-12-21T00:00:00.000Z",
  });
  assert.equal(getSweepState(db, "US", "ica_companies"), null);
});

test("board evidence uses sampled open-role titles", async () => {
  const calls: string[] = [];
  const evidence = await sampleBoardEvidence(
    [
      { ats: "greenhouse", ident: "acme", name: "Acme" },
      { ats: "lever", ident: "food", name: "Food Co" },
    ],
    {
      country: "IL",
      currency: "ILS",
      comp_period: "month",
      sources: {},
      clearance_patterns: [],
      exclude_title_patterns: [],
      city_aliases: {},
      currency_markers: {},
      remote_deny_regions: [],
      country_names: [],
    },
    {
      collect: async (companies) => {
        const company = companies[0];
        calls.push(company.name);
        return {
          jobs: Array.from({ length: 10 }, (_, i) => ({
            id: `${company.name}-${i}`,
            source: company.source,
            company: company.name,
            title: `${company.name} role ${i}`,
            url: "",
            locations: [],
            remote: false,
            hybrid: false,
            description: "",
            lang: "en",
            country: "IL",
          })),
          errors: [],
          perSource: {},
        };
      },
      maxTitles: 3,
    },
  );
  assert.deepEqual(calls.sort(), ["Acme", "Food Co"]);
  assert.deepEqual(evidence[0].titles, ["Acme role 0", "Acme role 1", "Acme role 2"]);
  assert.equal(evidence[0].key, "greenhouse:acme");
});

test("the board classifier validates model labels against the segment taxonomy", async () => {
  let prompt = "";
  let user = "";
  const result = await classifyBoardSegments(
    [
      { key: "greenhouse:acme", name: "Acme", titles: ["Chef", "Line Cook"] },
      { key: "greenhouse:beta", name: "Beta", titles: ["Accountant"] },
    ],
    {
      chatFn: async (system, input) => {
        prompt = system;
        user = input;
        return {
          text: JSON.stringify({
            results: [
              { key: "greenhouse:acme", segments: ["food", "unknown"] },
              { key: "greenhouse:beta", segments: ["finance", "services"] },
            ],
          }),
          model: "test",
          tokensIn: 1,
          tokensOut: 1,
        };
      },
    },
  );
  assert.match(prompt, /Allowed segments/);
  assert.match(prompt, /food:/);
  assert.match(user, /Line Cook/);
  assert.deepEqual([...result.get("greenhouse:acme") ?? []], ["food"]);
  assert.deepEqual([...result.get("greenhouse:beta") ?? []], ["finance", "services"]);
});

test("the classifier records an explicit empty answer as classified", async () => {
  const result = await classifyBoardSegments(
    [{ key: "greenhouse:acme", name: "Acme", titles: [] }],
    {
      chatFn: async () => ({
        text: JSON.stringify({ results: [{ key: "greenhouse:acme", segments: [] }] }),
        model: "test",
        tokensIn: 1,
        tokensOut: 1,
      }),
    },
  );
  assert.deepEqual(result.get("greenhouse:acme"), []);
});

test("a malformed classifier reply fails instead of inventing labels", async () => {
  await assert.rejects(
    classifyBoardSegments(
      [{ key: "greenhouse:acme", name: "Acme", titles: [] }],
      {
        chatFn: async () => ({ text: "not json", model: "test", tokensIn: 1, tokensOut: 1 }),
      },
    ),
    /no JSON/,
  );
});

test("the Israeli registry sweep advances its cursor and stores verified hits", async () => {
  const db = openCatalog(":memory:");
  const calls: number[] = [];
  let seenNames: string[] = [];
  const hits: BoardHit[] = [
    { name: "Acme", source: "greenhouse", ident: "acme", openRoles: 3 },
  ];
  const result = await sweepIsraelRegistry({
    db,
    skip: new Set(["foodco"]),
    discover: async (options) => {
      seenNames = options.names;
      return { names: options.names.length, probed: options.names.length, hits, checked: options.names, errors: [] };
    },
    fetchWindow: async ({ offset, limit }) => {
      calls.push(offset);
      assert.equal(limit, 32000);
      return {
        companies: [{ name: "Acme" }, { name: "Food Co" }],
        total: 400000,
        offset,
        nextOffset: offset + 32000,
      };
    },
    fetchMeta: async () => ({
      title: "מאגר חברות",
      license: "Other (Open)",
      lastModified: "2026-12-21T02:12:51.000Z",
    }),
    now: () => "2026-12-21T03:00:00.000Z",
  });
  assert.deepEqual(seenNames, ["Acme"], "known company names are skipped");
  assert.deepEqual(calls, [0]);
  assert.equal(result.names, 1);
  assert.equal(result.hits.length, 1);
  assert.equal(result.nextCursor, 32000);
  assert.equal(result.cycleComplete, false);
  assert.deepEqual(getSweepState(db, "IL", "ica_companies"), {
    cursor: 32000,
    updatedAt: "2026-12-21T03:00:00.000Z",
  });
  assert.deepEqual(getDiscoverySource(db, ISRAEL_REGISTRY_ID)?.lastModified, "2026-12-21T02:12:51.000Z");
  assert.equal(catalogBoards(db, "IL")[0].ident, "acme");

  setSweepState(db, "IL", "ica_companies", 399000, "2026-12-21T03:00:00.000Z");
  const finished = await sweepIsraelRegistry({
    db,
    discover: async (options) => ({ names: 0, probed: 0, hits: [], checked: options.names, errors: [] }),
    fetchWindow: async ({ offset }) => {
      calls.push(offset);
      return { companies: [], total: 400000, offset, nextOffset: offset + 2000 };
    },
    fetchMeta: async () => {
      throw new Error("metadata down");
    },
    now: () => "2026-12-21T04:00:00.000Z",
  });
  assert.equal(getSweepState(db, "IL", "ica_companies")?.cursor, 0, "the cursor wraps at the end");
  assert.equal(finished.cycleComplete, true, "the last window completes the register cycle");
  assert.deepEqual(calls, [0, 399000]);
});

const ISRAEL_REGISTRY_ID = "IL:ica_companies";
