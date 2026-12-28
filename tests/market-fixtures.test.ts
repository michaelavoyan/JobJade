import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMarketManifest,
  renderMarketManifest,
} from "../scripts/build-market-manifest.ts";
import { selectedMarkets } from "../scripts/build-index.ts";
import { buildIndexMatrix } from "../scripts/market-matrix.ts";
import { LEGACY_ROOT_INDEX_MARKET, MARKET_MANIFEST, isIndexMarket } from "../src/shared/market-manifest.ts";
import { availableMarketOptions, availableMarkets, templateSeedFiles } from "../src/engine/setup.ts";
import { configDir, setConfigDir, templatesDir } from "../src/engine/util.ts";
import { listBoards, open, upsertBoards } from "../src/storage/db.ts";
import { buildMarketIndex } from "../src/engine/aggregation/build.ts";
import { verifyIndex } from "../src/index/verify.ts";
import { getCatalogMeta, openCatalog, recordCatalogBoards } from "../src/engine/aggregation/catalog.ts";
import { growCompanyDirectory } from "../src/engine/run/collect-stage.ts";
import { withDeps } from "../src/engine/run/deps.ts";
import { defaultOptions } from "../src/engine/run/types.ts";
import { runCompanyListDiscovery } from "../src/engine/discover-run.ts";

const FIXTURE_MARKET = `country: ZZ
market_label: Exampleland
launch_state: public
currency: ZZZ
comp_period: month
company_list: israel_high_tech
company_list_categories:
  - "Category:Example companies"
seed_search_text: Exampleland
country_names: [Exampleland]
currency_markers: { ZZZ: ["Z$"] }
city_aliases: { "Example City": "Example City" }
clearance_patterns: []
exclude_title_patterns: []
remote_deny_regions: []
sources:
  greenhouse: { enabled: true }
`;

function fixtureTemplates(): string {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-market-fixture-"));
  copyFileSync(join(templatesDir(), "profile.yaml"), join(dir, "profile.yaml"));
  writeFileSync(join(dir, "market.zz.yaml"), FIXTURE_MARKET, "utf8");
  return dir;
}

test("the committed market manifest matches the templates", () => {
  const generated = renderMarketManifest(buildMarketManifest(templatesDir()));
  const committed = readFileSync(join(import.meta.dirname, "..", "src", "shared", "market-manifest.ts"), "utf8");
  assert.equal(committed, generated, "run npm run build:markets after editing a template");
  assert.deepEqual(MARKET_MANIFEST.map((entry) => entry.code), ["IL", "US"]);
  assert.equal(LEGACY_ROOT_INDEX_MARKET, "IL");
});

test("the manifest rejects a template whose filename slug differs from its country code", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-market-slug-"));
  try {
    writeFileSync(
      join(dir, "market.uk.yaml"),
      FIXTURE_MARKET.replace("country: ZZ", "country: GB"),
      "utf8",
    );
    assert.throws(() => buildMarketManifest(dir), /slug "uk" must match country code "GB"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the manifest requires valid market label and launch metadata", () => {
  const dir = fixtureTemplates();
  try {
    const file = join(dir, "market.zz.yaml");
    writeFileSync(file, FIXTURE_MARKET.replace("launch_state: public", "launch_state: beta"), "utf8");
    assert.throws(() => buildMarketManifest(dir), /launch_state must be/);
    writeFileSync(file, FIXTURE_MARKET.replace("market_label: Exampleland\n", ""), "utf8");
    assert.throws(() => buildMarketManifest(dir), /market_label is required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixture market appears in manifest consumers without code switches", () => {
  const dir = fixtureTemplates();
  try {
    const entries = buildMarketManifest(dir);
    assert.equal(entries.length, 1);
    const fixture = entries[0];
    assert.equal(fixture.code, "ZZ");
    assert.equal(fixture.slug, "zz");
    assert.equal(fixture.file, "market.zz.yaml");
    assert.equal(fixture.label, "Exampleland");
    assert.equal(fixture.launch, "public");
    assert.deepEqual(availableMarketOptions(dir), [
      { code: "zz", label: "Exampleland", launch: "public" },
    ]);
    assert.equal(fixture.companyList, "israel_high_tech");
    assert.deepEqual(fixture.companyListCategories, ["Category:Example companies"]);
    assert.equal(fixture.seedSearchText, "Exampleland");
    assert.match(renderMarketManifest(entries), /"code": "ZZ"/);

    assert.deepEqual(availableMarkets(dir), ["zz"]);
    const seeded = templateSeedFiles(entries, "profile: test");
    assert.deepEqual(seeded.map(([path]) => path), [
      "/templates/profile.yaml",
      "/templates/market.zz.yaml",
    ]);
    assert.equal(seeded[1][1], FIXTURE_MARKET);

    assert.equal(isIndexMarket("zz", entries), true);
    assert.equal(isIndexMarket("US", entries), false);
    const worker = readFileSync(join(import.meta.dirname, "..", "src", "worker", "index.ts"), "utf8");
    assert.match(worker, /isIndexMarket\(market\)/, "Worker routing uses the shared manifest predicate");

    assert.deepEqual(buildIndexMatrix(undefined, entries).include, [
      { market: "ZZ", slug: "zz", legacy_root: false },
    ]);
    assert.deepEqual(buildIndexMatrix("zz", entries).include[0].market, "ZZ");
    assert.deepEqual(
      selectedMarkets(["--market", "zz"], {}, entries.map((entry) => ({ code: entry.code, file: entry.file }))),
      [{ code: "ZZ", file: "market.zz.yaml" }],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixture backfill provider builds and completes without builder switches", async () => {
  const dir = fixtureTemplates();
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const statePath = join(dir, "state.sqlite");
  try {
    writeFileSync(
      join(dir, "market.zz.yaml"),
      FIXTURE_MARKET +
        "\naggregation:\n  backfill: zz\n  sweep: fixture_sweep\n  backfill_sweep: fixture_sweep\n",
      "utf8",
    );
    let scanned = false;
    let ran = false;
    const built = await buildMarketIndex({
      market: { code: "ZZ", file: "market.zz.yaml" },
      templatesRoot: dir,
      statePath,
      privateKey: pem,
      seedBoards: [],
      fetchIndex: async () => null,
      backfill: "zz",
      windowRows: 123,
      runScan: async () => {
        scanned = true;
        return { added: 1, matchedRoles: 0, seconds: 0.1 };
      },
      sweeps: {
        fixture_sweep: {
          summaryKey: "zzSweep",
          label: "Fixture sweep",
          backfill: {
            id: "zz",
            market: { code: "ZZ", file: "market.zz.yaml" },
            completionMetaKey: "zz_backfill_completed_at",
            envWindow: "ZZ_BACKFILL_WINDOW",
            defaultWindow: 100,
            targetPath: "dist/index-zz.json",
            readCursor: () => 0,
          },
          run: async ({ catalog, windowRows }) => {
            ran = true;
            assert.equal(windowRows, 123);
            recordCatalogBoards(catalog, "ZZ", [
              { ats: "greenhouse", ident: "zzco", name: "ZZ Co", openRoles: 3 },
            ]);
            return { summary: { names: 1, hits: 1 }, message: "fixture", complete: true };
          },
        },
      },
      classify: async () => new Map(),
      now: () => new Date("2026-12-28T08:00:00.000Z"),
    });
    assert.equal(scanned, false, "a backfill build skips the market scan");
    assert.equal(ran, true);
    assert.deepEqual(built.index.boards.map((board) => board.ident), ["zzco"]);
    const catalog = openCatalog(statePath);
    try {
      assert.equal(
        getCatalogMeta(catalog, "zz_backfill_completed_at"),
        "2026-12-28T08:00:00.000Z",
      );
      const row = catalog
        .prepare("SELECT summary FROM run_log WHERE country = ? ORDER BY rowid DESC LIMIT 1")
        .get("ZZ") as { summary: string };
      const summary = JSON.parse(row.summary) as Record<string, unknown>;
      assert.deepEqual(summary.zzSweep, { names: 1, hits: 1 });
    } finally {
      catalog.close();
    }
    await assert.rejects(
      () =>
        buildMarketIndex({
          market: { code: "ZZ", file: "market.zz.yaml" },
          templatesRoot: dir,
          statePath,
          privateKey: pem,
          seedBoards: [],
          fetchIndex: async () => null,
          backfill: "other",
          runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0 }),
          classify: async () => new Map(),
        }),
      /only supported for markets configured with that backfill/,
    );
    const backfillJob = {
      id: "zz",
      market: { code: "ZZ", file: "market.zz.yaml" },
      completionMetaKey: "zz_backfill_completed_at",
      envWindow: "ZZ_BACKFILL_WINDOW",
      defaultWindow: 100,
      targetPath: "dist/index-zz.json",
      readCursor: () => 0,
    };
    await assert.rejects(
      () =>
        buildMarketIndex({
          market: { code: "ZZ", file: "market.zz.yaml" },
          templatesRoot: dir,
          statePath,
          privateKey: pem,
          seedBoards: [],
          fetchIndex: async () => null,
          backfill: "zz",
          runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0 }),
          sweeps: {
            fixture_sweep: {
              summaryKey: "zzSweep",
              label: "Fixture sweep",
              backfill: { ...backfillJob, id: "other" },
              run: async () => ({ summary: {}, message: "other" }),
            },
          },
          classify: async () => new Map(),
        }),
      /no registered matching sweep/,
    );
    await assert.rejects(
      () =>
        buildMarketIndex({
          market: { code: "ZZ", file: "market.zz.yaml" },
          templatesRoot: dir,
          statePath,
          privateKey: pem,
          seedBoards: [],
          fetchIndex: async () => null,
          backfill: "zz",
          runScan: async () => ({ added: 0, matchedRoles: 0, seconds: 0 }),
          sweeps: {
            fixture_sweep: {
              summaryKey: "zzSweep",
              label: "Fixture sweep",
              backfill: { ...backfillJob, completionMetaKey: "" },
              run: async () => ({ summary: {}, message: "missing meta" }),
            },
          },
          classify: async () => new Map(),
        }),
      /missing completion metadata/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixture market builds a signed index and collects with config-driven providers", async () => {
  const dir = fixtureTemplates();
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const before = configDir();
  try {
    const built = await buildMarketIndex({
      market: { code: "ZZ", file: "market.zz.yaml" },
      templatesRoot: dir,
      privateKey: pem,
      seedBoards: [],
      fetchIndex: async () => null,
      runScan: async (db) => {
        upsertBoards(db, [{ ats: "greenhouse", ident: "exampleco", name: "Example Co", openRoles: 2 }]);
        return { added: 1, matchedRoles: 0, seconds: 0.1 };
      },
      classify: async () => new Map(),
      now: () => new Date("2026-12-27T08:00:00.000Z"),
    });
    assert.equal(built.index.market, "ZZ");
    assert.deepEqual(built.index.boards.map((board) => board.ident), ["exampleco"]);
    const verified = await verifyIndex(built.payload, built.signature, built.publicKey, { market: "ZZ" });
    assert.equal(verified.market, "ZZ");

    const config = mkdtempSync(join(tmpdir(), "jobjade-market-config-"));
    writeFileSync(join(config, "market.yaml"), FIXTURE_MARKET, "utf8");
    setConfigDir(config);
    const db = open(":memory:");
    let probed: readonly string[] = [];
    const errors = await growCompanyDirectory(
      db,
      withDeps({
        companyList: async () => [{ name: "Example Co" }],
        discoverFromList: async (options) => {
          probed = options?.names ?? [];
          return {
            names: probed.length,
            probed: probed.length,
            hits: [{ name: "Example Co", source: "greenhouse", ident: "exampleco", openRoles: 2 }],
            checked: [...probed],
            errors: [],
          };
        },
      }),
      { ...defaultOptions("scan"), companyList: true },
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(probed, ["Example Co"]);
    assert.ok(listBoards(db).some((board) => board.ident === "exampleco"));

    let seenCategories: readonly string[] | undefined;
    await runCompanyListDiscovery(db, {
      limit: 1,
      categories: ["Category:Example companies"],
      discover: async (options) => {
        seenCategories = options?.categories;
        return { names: 0, probed: 0, hits: [], checked: [], errors: [] };
      },
    });
    assert.deepEqual(seenCategories, ["Category:Example companies"]);
    rmSync(config, { recursive: true, force: true });
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});
