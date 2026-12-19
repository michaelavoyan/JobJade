import { test } from "node:test";
import assert from "node:assert/strict";
import {
  jobMatchesRegions,
  marketRegionKeys,
  selectedRegions,
} from "../src/engine/filter/location.ts";
import type { Market, Profile } from "../src/engine/config.ts";

const market = {
  location_regions: {
    center: ["Tel Aviv", "Ramat Gan"],
    north: ["Haifa"],
    south: ["Beersheba"],
  },
} as unknown as Market;

const profile = (regions: string[]) =>
  ({ locations: { allowed: [], regions, remote_ok: true, hybrid_ok: true, onsite_only_ok: false } }) as unknown as Profile;

test("region keys and selected regions drop unknown selections", () => {
  assert.deepEqual(marketRegionKeys(market), ["center", "north", "south"]);
  assert.deepEqual(selectedRegions(profile(["south", "bogus", "south", "center"]), market), [
    "south",
    "center",
  ]);
  assert.deepEqual(selectedRegions(null, market), []);
  assert.deepEqual(selectedRegions(profile(["center"]), { country: "US" } as unknown as Market), []);
});

test("jobMatchesRegions keeps remote and unknown locations and drops known outside areas", () => {
  const job = (locations: string[], remote = false) => ({ locations, remote });
  assert.equal(jobMatchesRegions(job(["Haifa"]), [], market), true);
  assert.equal(jobMatchesRegions(job(["Haifa"]), ["center"], market), false);
  assert.equal(jobMatchesRegions(job(["Haifa"]), ["north"], market), true);
  assert.equal(jobMatchesRegions(job(["Tel Aviv-Yafo, Israel"]), ["center"], market), true);
  assert.equal(jobMatchesRegions(job(["Haifa"], true), ["center"], market), true);
  assert.equal(jobMatchesRegions(job([]), ["center"], market), true);
  assert.equal(jobMatchesRegions(job(["Israel"]), ["center"], market), true);
  assert.equal(jobMatchesRegions(job(["Unknown Town"]), ["center"], market), true);
  assert.equal(jobMatchesRegions(job(["Haifa", "Tel Aviv"]), ["center"], market), true);
});
