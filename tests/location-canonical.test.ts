import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { buildJob } from "../src/engine/enrich/index.ts";
import { canonicalLocation } from "../src/engine/enrich/location.ts";
import { jobMatchesRegions, locationsInMarket } from "../src/engine/filter/location.ts";
import { templatesDir } from "../src/engine/util.ts";
import type { Market } from "../src/engine/config.ts";

const IL = parse(readFileSync(join(templatesDir(), "market.il.yaml"), "utf8")) as Market;

function posting(locations: string[]) {
  return buildJob(
    {
      source: "test",
      company: "Example Corp",
      title: "Engineer",
      url: "https://example.com/job",
      locations,
      description: "",
    },
    IL,
  );
}

test("longest whole-word location alias wins over its prefix", () => {
  assert.deepEqual(canonicalLocation(["Tirat Carmel"], IL.city_aliases).cities, ["Tirat Carmel"]);
  const tirat = posting(["Tirat Carmel"]);
  assert.deepEqual(tirat.locations, ["Tirat Carmel"]);
  assert.equal(jobMatchesRegions(tirat, ["north"], IL), true);
  assert.equal(jobMatchesRegions(tirat, ["center"], IL), false);

  const tira = posting(["Tira"]);
  assert.deepEqual(tira.locations, ["Tira"]);
  assert.equal(jobMatchesRegions(tira, ["center"], IL), true);
  assert.equal(jobMatchesRegions(tira, ["north"], IL), false);
  assert.equal(locationsInMarket(tirat.locations, IL), true);
});

test("market checks use whole-word city and country matching", () => {
  const tirat = posting(["Tirat Carmel"]);
  assert.equal(locationsInMarket(tirat.locations, IL), true);
  const foreignPrefix = posting(["Israelville"]);
  assert.equal(locationsInMarket(foreignPrefix.locations, IL), false);
});
