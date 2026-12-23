import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getCatalogMeta,
  getTextSweepState,
  openCatalog,
  setCatalogMeta,
  setTextSweepState,
} from "../src/engine/aggregation/catalog.ts";
import { formatUsBackfillOutputs, runUsBackfill } from "../scripts/backfill-us.ts";

function stateWith(done?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-us-backfill-test-"));
  const path = join(dir, "state.sqlite");
  const db = openCatalog(path);
  if (done) setCatalogMeta(db, "us_backfill_completed_at", done);
  db.close();
  return path;
}

test("the US backfill stops when the full registry cycle is complete", async () => {
  const statePath = stateWith("2026-12-23T10:00:00.000Z");
  const targetPath = join(statePath, "..", "index-us.json");
  try {
    let built = false;
    const result = await runUsBackfill({
      statePath,
      privateKey: "unused",
      targetPath,
      build: async () => {
        built = true;
        throw new Error("must not build after completion");
      },
    });
    assert.equal(result.skipped, true);
    assert.equal(result.complete, true);
    assert.equal(result.advanced, false);
    assert.match(result.reason ?? "", /complete/i);
    assert.equal(built, false);
    assert.equal(existsSync(targetPath), false);
  } finally {
    rmSync(join(statePath, ".."), { recursive: true, force: true });
  }
});

test("an incomplete US backfill builds a us-only index and writes the signed artifact", async () => {
  const statePath = stateWith();
  const targetPath = join(statePath, "..", "index-us.json");
  try {
    let seen: Record<string, unknown> | null = null;
    const result = await runUsBackfill({
      statePath,
      privateKey: "key",
      configuredPublicKey: "pub",
      targetPath,
      build: async (options) => {
        seen = options as unknown as Record<string, unknown>;
        return {
          index: { version: 2, builtAt: "2026-12-23T09:00:00.000Z", market: "US", boards: [] },
          payload: "payload",
          signature: "signature",
          publicKey: "pub",
          boards: 4,
          classified: 2,
        };
      },
    });
    assert.equal(result.skipped, false);
    assert.equal(result.boards, 4);
    assert.equal(result.classified, 2);
    assert.equal(result.complete, false);
    assert.equal(result.advanced, false, "no catalog cursor movement means the loop must not continue");
    assert.equal(result.cursor, "ny_corporations=,tx_franchise=");
    assert.equal(seen?.usBackfillOnly, true);
    assert.equal(seen?.usRegistryWindowRows, 16000);
    assert.deepEqual(seen?.market, { code: "US", file: "market.us.yaml" });
    assert.deepEqual(JSON.parse(readFileSync(targetPath, "utf8")), {
      payload: "payload",
      signature: "signature",
    });
    assert.equal(getCatalogMeta(openCatalog(statePath), "us_backfill_completed_at"), null);
  } finally {
    rmSync(join(statePath, ".."), { recursive: true, force: true });
  }
});

test("the US backfill reports cursor progress and completion for the self-chaining workflow", async () => {
  const statePath = stateWith();
  const targetPath = join(statePath, "..", "index-us.json");
  try {
    const seed = openCatalog(statePath);
    setTextSweepState(seed, "US", "ny_corporations", "1051050", "2026-12-23T09:00:00.000Z");
    seed.close();

    const advanced = await runUsBackfill({
      statePath,
      privateKey: "key",
      targetPath,
      build: async () => {
        const db = openCatalog(statePath);
        setTextSweepState(db, "US", "ny_corporations", "1061050", "2026-12-23T09:30:00.000Z");
        db.close();
        return {
          index: { version: 2, builtAt: "2026-12-23T09:30:00.000Z", market: "US", boards: [] },
          payload: "payload",
          signature: "signature",
          publicKey: "pub",
          boards: 1,
          classified: 0,
        };
      },
    });
    assert.equal(advanced.complete, false);
    assert.equal(advanced.advanced, true);
    assert.equal(advanced.cursor, "ny_corporations=1061050,tx_franchise=");
    assert.equal(
      formatUsBackfillOutputs(advanced),
      "complete=false\nadvanced=true\ncursor=ny_corporations=1061050,tx_franchise=\n",
    );

    const final = await runUsBackfill({
      statePath,
      privateKey: "key",
      targetPath,
      build: async () => {
        const db = openCatalog(statePath);
        setTextSweepState(db, "US", "ny_corporations", "done", "2026-12-23T10:00:00.000Z");
        setTextSweepState(db, "US", "tx_franchise", "done", "2026-12-23T10:00:00.000Z");
        setCatalogMeta(db, "us_backfill_completed_at", "2026-12-23T10:00:00.000Z");
        db.close();
        return {
          index: { version: 2, builtAt: "2026-12-23T10:00:00.000Z", market: "US", boards: [] },
          payload: "payload",
          signature: "signature",
          publicKey: "pub",
          boards: 1,
          classified: 0,
        };
      },
    });
    assert.equal(final.complete, true, "the completion marker stops the loop");
    assert.equal(
      getTextSweepState(openCatalog(statePath), "US", "tx_franchise")?.cursor,
      "done",
    );
  } finally {
    rmSync(join(statePath, ".."), { recursive: true, force: true });
  }
});
