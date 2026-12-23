import { test } from "node:test";
import assert from "node:assert/strict";
import {
  catalogBoards,
  getTextSweepState,
  openCatalog,
} from "../src/engine/aggregation/catalog.ts";
import {
  sweepUsRegistries,
  US_REGISTRY_DONE,
  usRegistryWindow,
  type UsRegistryWindow,
} from "../src/engine/aggregation/us-registry.ts";

test("a US registry window builds a keyset Socrata query and parses rows", async () => {
  let seen = "";
  const window = await usRegistryWindow("ny_corporations", {
    after: "1051050",
    limit: 2,
    fetchFn: async (input) => {
      seen = String(input);
      return new Response(
        JSON.stringify([
          { dos_id: "1051051", current_entity_name: "  Example Realty,  Ltd. " },
          { dos_id: "1051052", current_entity_name: "" },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const url = new URL(seen);
  assert.equal(url.origin + url.pathname, "https://data.ny.gov/resource/n9v6-gdp6.json");
  assert.equal(url.searchParams.get("$select"), "dos_id,current_entity_name");
  assert.equal(url.searchParams.get("$order"), "dos_id ASC");
  assert.equal(url.searchParams.get("$limit"), "2");
  assert.equal(url.searchParams.get("$where"), "dos_id > '1051050'");
  assert.deepEqual(window.rows, [
    { id: "1051051", name: "Example Realty, Ltd." },
    { id: "1051052", name: "" },
  ]);
  assert.equal(window.done, false);
});

test("the Texas registry uses the franchise taxpayer dataset and marks short pages done", async () => {
  let seen = "";
  const window = await usRegistryWindow("tx_franchise", {
    limit: 5,
    fetchFn: async (input) => {
      seen = String(input);
      return new Response(
        JSON.stringify([{ taxpayer_number: "10082832105", taxpayer_name: "Example Co" }]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const url = new URL(seen);
  assert.equal(url.origin + url.pathname, "https://data.texas.gov/resource/9cir-efmm.json");
  assert.equal(url.searchParams.get("$select"), "taxpayer_number,taxpayer_name");
  assert.equal(url.searchParams.get("$where"), null);
  assert.equal(window.done, true);
  assert.deepEqual(window.rows, [{ id: "10082832105", name: "Example Co" }]);
});

test("the US registry sweep advances keyset cursors, records hits and marks both sources done", async () => {
  const db = openCatalog(":memory:");
  const pages: Record<string, UsRegistryWindow[]> = {
    ny_corporations: [
      {
        source: "ny_corporations",
        rows: [
          { id: "1", name: "Example One" },
          { id: "2", name: "Example Two" },
        ],
        done: false,
      },
      { source: "ny_corporations", rows: [{ id: "3", name: "Example Three" }], done: true },
    ],
    tx_franchise: [
      { source: "tx_franchise", rows: [{ id: "900", name: "Example Texas" }], done: true },
    ],
  };
  const cursors: (string | undefined)[] = [];
  const probed: string[][] = [];
  const fetchWindow = async (
    source: string,
    options: { after?: string; limit?: number },
  ): Promise<UsRegistryWindow> => {
    cursors.push(options.after);
    const next = pages[source].shift();
    assert.ok(next, `unexpected extra page for ${source}`);
    return next;
  };
  const discover = async ({ names }: { names: string[]; limit: number }) => {
    probed.push(names);
    const hits = names
      .filter((name) => name.includes("One"))
      .map((name) => ({
        name,
        source: "greenhouse" as const,
        ident: "exampleone",
        openRoles: 2,
      }));
    return { names: names.length, probed: names.length, hits, checked: names, errors: [] };
  };
  const now = () => "2026-12-23T08:00:00.000Z";

  const first = await sweepUsRegistries({ db, limit: 2, fetchWindow, discover, now });
  assert.equal(first.source, "ny_corporations");
  assert.equal(first.fetched, 2);
  assert.equal(first.hits, 1);
  assert.equal(first.cycleComplete, false);
  assert.equal(getTextSweepState(db, "US", "ny_corporations")?.cursor, "2");
  assert.deepEqual(cursors, [undefined]);
  assert.deepEqual(probed, [["Example One", "Example Two"]]);
  assert.deepEqual(
    catalogBoards(db, "US").map((board) => board.ident),
    ["exampleone"],
  );

  const second = await sweepUsRegistries({ db, limit: 2, fetchWindow, discover, now });
  assert.equal(second.source, "ny_corporations");
  assert.equal(getTextSweepState(db, "US", "ny_corporations")?.cursor, US_REGISTRY_DONE);
  assert.equal(second.cycleComplete, false);
  assert.deepEqual(cursors, [undefined, "2"]);

  const third = await sweepUsRegistries({ db, limit: 2, fetchWindow, discover, now });
  assert.equal(third.source, "tx_franchise");
  assert.equal(third.cycleComplete, true);
  assert.equal(getTextSweepState(db, "US", "tx_franchise")?.cursor, US_REGISTRY_DONE);
  assert.strictEqual(probed[2]?.[0], "Example Texas");

  const fourth = await sweepUsRegistries({ db, limit: 2, fetchWindow, discover, now });
  assert.equal(fourth.source, null);
  assert.equal(fourth.cycleComplete, true);
  assert.equal(fourth.fetched, 0);
  db.close();
});

test("a US registry sweep skips known names and does not advance on a fetch failure", async () => {
  const db = openCatalog(":memory:");
  const namesSeen: string[][] = [];
  const result = await sweepUsRegistries({
    db,
    skip: new Set(["knownco"]),
    sources: ["ny_corporations"],
    limit: 10,
    fetchWindow: async () => ({
      source: "ny_corporations",
      rows: [
        { id: "10", name: "Known Co" },
        { id: "11", name: "Fresh Co" },
      ],
      done: true,
    }),
    discover: async ({ names }) => {
      namesSeen.push(names);
      return { names: names.length, probed: names.length, hits: [], checked: names, errors: [] };
    },
  });
  assert.deepEqual(namesSeen, [["Fresh Co"]]);
  assert.equal(result.cycleComplete, true);
  assert.equal(getTextSweepState(db, "US", "ny_corporations")?.cursor, US_REGISTRY_DONE);

  const db2 = openCatalog(":memory:");
  await assert.rejects(
    sweepUsRegistries({
      db: db2,
      limit: 10,
      fetchWindow: async () => {
        throw new Error("Socrata unavailable");
      },
      discover: async () => ({ names: 0, probed: 0, hits: [], checked: [], errors: [] }),
    }),
    /Socrata unavailable/,
  );
  assert.equal(getTextSweepState(db2, "US", "ny_corporations"), null);
  db.close();
  db2.close();
});
