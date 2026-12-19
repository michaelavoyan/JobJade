import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  jobMatchesRegions,
  marketRegionKeys,
  selectedRegions,
} from "../src/engine/filter/location.ts";
import { templatesDir } from "../src/engine/util.ts";
import type { Market, Profile } from "../src/engine/config.ts";

const market = {
  location_regions: {
    center: ["Tel Aviv", "Ramat Gan"],
    north: ["Haifa"],
    south: ["Beersheba"],
  },
} as unknown as Market;

const usMarket = parse(
  readFileSync(join(templatesDir(), "market.us.yaml"), "utf8"),
) as unknown as Market;
const ilMarket = parse(
  readFileSync(join(templatesDir(), "market.il.yaml"), "utf8"),
) as unknown as Market;

const profile = (regions: string[]) =>
  ({ locations: { allowed: [], regions, remote_ok: true, hybrid_ok: true, onsite_only_ok: false } }) as unknown as Profile;

const job = (locations: string[], remote = false) => ({ locations, remote });
const matches = (active: Market, locations: string[], regions: string[]) =>
  jobMatchesRegions(job(locations), regions, active);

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
  assert.equal(matches(market, ["Haifa"], []), true);
  assert.equal(matches(market, ["Haifa"], ["center"]), false);
  assert.equal(matches(market, ["Haifa"], ["north"]), true);
  assert.equal(matches(market, ["Tel Aviv-Yafo, Israel"], ["center"]), true);
  assert.equal(jobMatchesRegions(job(["Haifa"], true), ["center"], market), true);
  assert.equal(matches(market, [], ["center"]), true);
  assert.equal(matches(market, ["Israel"], ["center"]), true);
  assert.equal(matches(market, ["Unknown Town"], ["center"]), true);
  assert.equal(matches(market, ["Haifa", "Tel Aviv"], ["center"]), true);
});

test("region matching uses whole words and longer phrases, not substrings", () => {
  assert.equal(matches(ilMarket, ["Tirat Carmel"], ["center"]), false);
  assert.equal(matches(ilMarket, ["Tirat Carmel"], ["north"]), true);
  assert.equal(matches(usMarket, ["Little Rock, Arkansas"], ["midwest"]), false);
  assert.equal(matches(usMarket, ["Little Rock, Arkansas"], ["south"]), true);
  assert.equal(matches(usMarket, ["Washington, DC"], ["west"]), false);
  assert.equal(matches(usMarket, ["Washington, DC"], ["south"]), true);
  assert.equal(matches(usMarket, ["Washington DC"], ["west"]), false);
  assert.equal(matches(usMarket, ["Washington DC"], ["south"]), true);
});

test("an explicit state resolves an ambiguous city; a bare ambiguous city is unknown", () => {
  assert.equal(matches(usMarket, ["Portland, Maine"], ["west"]), false);
  assert.equal(matches(usMarket, ["Portland, Maine"], ["northeast"]), true);
  assert.equal(matches(usMarket, ["Columbus, Georgia"], ["midwest"]), false);
  assert.equal(matches(usMarket, ["Columbus, Georgia"], ["south"]), true);
  assert.equal(matches(usMarket, ["Aurora, Illinois"], ["west"]), false);
  assert.equal(matches(usMarket, ["Aurora, Illinois"], ["midwest"]), true);
  for (const city of ["Portland", "Aurora", "Columbus", "Rochester"]) {
    for (const region of ["northeast", "midwest", "south", "west"]) {
      assert.equal(matches(usMarket, [city], [region]), true, `${city} stays unknown for ${region}`);
    }
  }
});

test("city aliases resolve into their canonical city area", () => {
  assert.equal(matches(usMarket, ["NYC"], ["northeast"]), true);
  assert.equal(matches(usMarket, ["NYC"], ["west"]), false);
  assert.equal(matches(usMarket, ["Raleigh, NC"], ["south"]), true);
  assert.equal(matches(usMarket, ["Raleigh, NC"], ["midwest"]), false);
  assert.equal(matches(usMarket, ["SF Bay Area"], ["west"]), true);
  assert.equal(matches(usMarket, ["SF Bay Area"], ["south"]), false);
  assert.equal(matches(usMarket, ["Austin, TX"], ["northeast"]), false);
  assert.equal(matches(usMarket, ["Austin, TX"], ["south"]), true);
});
