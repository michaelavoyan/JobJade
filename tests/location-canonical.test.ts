import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { buildJob } from "../src/engine/enrich/index.ts";
import { canonicalLocation } from "../src/engine/enrich/location.ts";
import { jobAllowedInMarket, jobMatchesRegions, locationsInMarket } from "../src/engine/filter/location.ts";
import { includesLocaleTerm, matchAliases, wholeWordSpans } from "../src/engine/location-match.ts";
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


test("matchAliases keeps a free shorter occurrence after an overlapping longer one", () => {
  const matches = matchAliases("Washington DC, Washington", {
    Washington: "Washington",
    "Washington DC": "Washington, DC",
  });
  assert.deepEqual(matches.map(([, canonical]) => canonical), ["Washington, DC", "Washington"]);
  assert.deepEqual(wholeWordSpans("a washington b", "washington"), [{ start: 2, end: 12 }]);
  assert.equal(includesLocaleTerm("עבודה מהבית", ["עבודה מהבית"]), true);
  assert.equal(includesLocaleTerm("remotely", ["remote"]), false);
  assert.equal(includesLocaleTerm("fully remote role", ["remote"]), true);
});

test("remote deny regions use whole-word matching (Indiana is not India)", () => {
  const US = parse(readFileSync(join(templatesDir(), "market.us.yaml"), "utf8")) as Market;
  const indiana = { ...posting(["Remote - Indiana"]), country: "US", remote: true };
  assert.equal(jobAllowedInMarket(indiana, US), true);
  const india = { ...posting(["Remote - India"]), country: "US", remote: true };
  assert.equal(jobAllowedInMarket(india, US), false);
});
