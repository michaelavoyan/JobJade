import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getCatalogMeta,
  getSweepState,
  openCatalog,
  setCatalogMeta,
  setSweepState,
} from "../src/engine/aggregation/catalog.ts";
import { formatIcaBackfillOutputs, runIcaBackfill } from "../scripts/backfill-ica.ts";

function stateWith(done?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-backfill-test-"));
  const path = join(dir, "state.sqlite");
  const db = openCatalog(path);
  if (done) setCatalogMeta(db, "ica_backfill_completed_at", done);
  db.close();
  return path;
}

test("the ICA backfill stops when the full register cycle is complete", async () => {
  const statePath = stateWith("2026-12-22T10:00:00.000Z");
  const targetPath = join(statePath, "..", "index-il.json");
  try {
    let built = false;
    const result = await runIcaBackfill({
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

test("an incomplete ICA backfill builds an ica-only index and writes the signed artifact", async () => {
  const statePath = stateWith();
  const targetPath = join(statePath, "..", "index-il.json");
  try {
    let seen: Record<string, unknown> | null = null;
    const result = await runIcaBackfill({
      statePath,
      privateKey: "key",
      configuredPublicKey: "pub",
      targetPath,
      build: async (options) => {
        seen = options as unknown as Record<string, unknown>;
        return {
          index: { version: 2, builtAt: "2026-12-22T09:00:00.000Z", market: "IL", boards: [] },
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
    assert.equal(result.cursor, 0);
    assert.equal(seen?.icaOnly, true);
    assert.equal(seen?.icaWindowRows, 16000);
    assert.deepEqual(seen?.market, { code: "IL", file: "market.il.yaml" });
    assert.deepEqual(JSON.parse(readFileSync(targetPath, "utf8")), {
      payload: "payload",
      signature: "signature",
    });
    assert.equal(getCatalogMeta(openCatalog(statePath), "ica_backfill_completed_at"), null);
  } finally {
    rmSync(join(statePath, ".."), { recursive: true, force: true });
  }
});

test("the ICA backfill reports cursor progress and completion for the self-chaining workflow", async () => {
  const statePath = stateWith();
  const targetPath = join(statePath, "..", "index-il.json");
  try {
    const seed = openCatalog(statePath);
    setSweepState(seed, "IL", "ica_companies", 128000, "2026-12-22T09:00:00.000Z");
    seed.close();

    const advanced = await runIcaBackfill({
      statePath,
      privateKey: "key",
      targetPath,
      build: async () => {
        const db = openCatalog(statePath);
        setSweepState(db, "IL", "ica_companies", 144000, "2026-12-22T09:30:00.000Z");
        db.close();
        return {
          index: { version: 2, builtAt: "2026-12-22T09:30:00.000Z", market: "IL", boards: [] },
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
    assert.equal(advanced.cursor, 144000);
    assert.equal(
      formatIcaBackfillOutputs(advanced),
      "complete=false\nadvanced=true\ncursor=144000\n",
    );

    const final = await runIcaBackfill({
      statePath,
      privateKey: "key",
      targetPath,
      build: async () => {
        const db = openCatalog(statePath);
        setSweepState(db, "IL", "ica_companies", 0, "2026-12-22T10:00:00.000Z");
        setCatalogMeta(db, "ica_backfill_completed_at", "2026-12-22T10:00:00.000Z");
        db.close();
        return {
          index: { version: 2, builtAt: "2026-12-22T10:00:00.000Z", market: "IL", boards: [] },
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
      getSweepState(openCatalog(statePath), "IL", "ica_companies")?.cursor,
      0,
    );
  } finally {
    rmSync(join(statePath, ".."), { recursive: true, force: true });
  }
});
