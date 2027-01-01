import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import {
  jobAllowedInMarket,
  jobMatchesRegions,
  marketEligibility,
  marketRegionKeys,
  selectedRegions,
} from "../src/engine/filter/location.ts";
import { configDir, setConfigDir, templatesDir } from "../src/engine/util.ts";
import { hasGeographicEvidence } from "../src/engine/location-match.ts";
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
  assert.equal(matches(market, ["Tel Aviv"], ["center"]), true);
  assert.equal(jobMatchesRegions(job(["Haifa"], true), ["center"], market), false);
  assert.equal(
    jobMatchesRegions(job(["Haifa"], true), ["center"], market, { includeRemoteOutsideAreas: true }),
    true,
  );
  assert.equal(matches(market, [], ["center"]), true);
  assert.equal(matches(market, ["Israel"], ["center"]), true);
  assert.equal(matches(market, ["Unknown Town"], ["center"]), true);
  assert.equal(matches(market, ["Haifa", "Tel Aviv"], ["center"]), true);
});

test("country eligibility is hard: remote never includes foreign or generic roles", () => {
  const remote = (locations: string[], country = "IL") => ({
    id: "r",
    source: "test",
    company: "Acme",
    title: "Role",
    url: "https://example.com/r",
    locations,
    remote: true,
    hybrid: false,
    description: "Remote role.",
    lang: "en",
    country,
  });
  // Foreign remote always fails country eligibility, with or without area preference.
  assert.equal(jobAllowedInMarket(remote(["New York, NY"]), ilMarket), false);
  assert.equal(jobAllowedInMarket(remote(["London, United Kingdom"]), ilMarket), false);
  assert.equal(jobAllowedInMarket(remote(["Remote - US"]), ilMarket), false);
  assert.equal(jobAllowedInMarket(remote(["Remote - EMEA"]), usMarket), false);
  // Generic/global remote has no positive country evidence.
  for (const locations of [
    ["Worldwide remote"],
    ["Anywhere"],
    ["Remote"],
    ["Work from home"],
    [],
  ]) {
    assert.equal(jobAllowedInMarket(remote(locations), ilMarket), false, JSON.stringify(locations));
  }
  // A remote role tied to this market passes market eligibility, then the area filter.
  assert.equal(jobAllowedInMarket(remote(["Tel Aviv, Israel"]), ilMarket), true);
  assert.equal(jobAllowedInMarket(remote(["Remote - Israel"]), ilMarket), true);
  assert.equal(jobMatchesRegions(remote(["Tel Aviv, Israel"]), ["center"], ilMarket), true);
  assert.equal(jobMatchesRegions(remote(["Haifa, Israel"]), ["center"], ilMarket), false);
  assert.equal(
    jobMatchesRegions(remote(["Haifa, Israel"]), ["center"], ilMarket, {
      includeRemoteOutsideAreas: true,
    }),
    true,
  );
  // Unknown/unmapped locations never establish country eligibility.
  assert.equal(jobAllowedInMarket(remote(["Mystery Town"]), ilMarket), false);
  // Explicit foreign job.country remains a hard rejection even with a local location.
  assert.equal(jobAllowedInMarket(remote(["Tel Aviv, Israel"], "US"), ilMarket), false);
  // Remote jobs still respect a market's denied remote regions.
  assert.equal(jobAllowedInMarket(remote(["New York, NY"], "US"), usMarket), true);
  assert.equal(jobAllowedInMarket(remote(["Remote - EMEA"], "US"), usMarket), false);
});

test("country-code evidence rejects subdivision suffixes and remote-deny regions stay isolated", () => {
  const remote = (locations: string[], country = "IL") => ({
    id: "r",
    source: "test",
    company: "Acme",
    title: "Role",
    url: "https://example.com/r",
    locations,
    remote: true,
    hybrid: false,
    description: "Remote role.",
    lang: "en",
    country,
  });
  // IL is also a US state code: a foreign city segment must not prove Israel.
  for (const location of [
    "Chicago, IL",
    "Chicago,IL",
    "Chicago; IL",
    "Chicago | IL",
    "Remote - Chicago, IL",
  ]) {
    assert.equal(jobAllowedInMarket(remote([location]), ilMarket), false, location);
  }
  assert.equal(jobAllowedInMarket(remote(["Chicago, IL"], "US"), ilMarket), false);
  assert.equal(jobAllowedInMarket(remote(["Remote - IL"]), ilMarket), true);
  assert.equal(jobAllowedInMarket(remote(["Remote, IL"]), ilMarket), true);
  assert.equal(jobAllowedInMarket(remote(["Remote in IL"]), ilMarket), true);
  assert.equal(jobAllowedInMarket(remote(["Remote in US"], "US"), usMarket), true);
  assert.equal(jobAllowedInMarket(remote(["US based"], "US"), usMarket), true);
  assert.equal(jobAllowedInMarket(remote(["Tel Aviv, IL"]), ilMarket), true);

  // A country-evidenced remote job denied by market remote_deny_regions is rejected.
  assert.equal(jobAllowedInMarket(remote(["Tel Aviv, Israel", "US only"]), ilMarket), false);
  assert.equal(jobAllowedInMarket(remote(["Tel Aviv, Israel"]), ilMarket), true);
  assert.equal(jobAllowedInMarket(remote(["New York, NY", "EMEA"]), usMarket), false);
  assert.equal(jobAllowedInMarket(remote(["New York, NY"], "US"), usMarket), true);

  assert.equal(hasGeographicEvidence("Remote"), false);
  assert.equal(hasGeographicEvidence("in"), false);
  assert.equal(hasGeographicEvidence("Remote in Chicago"), true);
  assert.equal(hasGeographicEvidence("Work from home"), false);
  assert.equal(hasGeographicEvidence("100% Remote"), false);
  assert.equal(hasGeographicEvidence("Hybrid"), false);
  assert.equal(hasGeographicEvidence("עבודה מהבית"), false);
  assert.equal(hasGeographicEvidence("Remote - Israel"), true);
  assert.equal(hasGeographicEvidence(""), false);
});

test("marketEligibility fails closed when the market config is unreadable", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-market-eligibility-"));
  const before = configDir();
  setConfigDir(dir);
  try {
    const eligible = marketEligibility();
    assert.equal(
      eligible({
        id: "j",
        source: "test",
        company: "Example",
        title: "Role",
        url: "https://example.com/j",
        locations: ["Tel Aviv, Israel"],
        remote: false,
        hybrid: false,
        description: "",
        lang: "en",
        country: "IL",
      }),
      false,
    );
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region matching uses whole words and longer phrases, not substrings", () => {
  assert.equal(matches(ilMarket, ["Tirat Carmel"], ["center"]), false);
  assert.equal(matches(ilMarket, ["Tirat Carmel"], ["north"]), true);
  assert.equal(matches(usMarket, ["Little Rock, Arkansas"], ["ks"]), false);
  assert.equal(matches(usMarket, ["Little Rock, Arkansas"], ["ar"]), true);
  assert.equal(matches(usMarket, ["Washington, DC"], ["wa"]), false);
  assert.equal(matches(usMarket, ["Washington, DC"], ["dc"]), true);
  assert.equal(matches(usMarket, ["Washington DC"], ["wa"]), false);
  assert.equal(matches(usMarket, ["Washington DC"], ["dc"]), true);
});

test("an explicit state resolves an ambiguous city; a bare ambiguous city is unknown", () => {
  assert.equal(matches(usMarket, ["Portland, Maine"], ["or"]), false);
  assert.equal(matches(usMarket, ["Portland, Maine"], ["me"]), true);
  assert.equal(matches(usMarket, ["Columbus, Georgia"], ["oh"]), false);
  assert.equal(matches(usMarket, ["Columbus, Georgia"], ["ga"]), true);
  assert.equal(matches(usMarket, ["Aurora, Illinois"], ["co"]), false);
  assert.equal(matches(usMarket, ["Aurora, Illinois"], ["il"]), true);
  assert.equal(matches(usMarket, ["Kansas City, Kansas"], ["ks"]), true);
  assert.equal(matches(usMarket, ["Kansas City, Kansas"], ["mo"]), false);
  assert.equal(matches(usMarket, ["Kansas City, Missouri"], ["mo"]), true);
  assert.equal(matches(usMarket, ["Kansas City, Missouri"], ["ks"]), false);
  for (const city of ["Portland", "Aurora", "Columbus", "Rochester", "Kansas City"]) {
    for (const state of ["ca", "il", "ny", "tx"]) {
      assert.equal(matches(usMarket, [city], [state]), true, `${city} stays unknown for ${state}`);
    }
  }
});

test("city aliases resolve into their canonical city area", () => {
  assert.equal(matches(usMarket, ["NYC"], ["ny"]), true);
  assert.equal(matches(usMarket, ["NYC"], ["ca"]), false);
  assert.equal(matches(usMarket, ["Raleigh, NC"], ["nc"]), true);
  assert.equal(matches(usMarket, ["Raleigh, NC"], ["il"]), false);
  assert.equal(matches(usMarket, ["SF Bay Area"], ["ca"]), true);
  assert.equal(matches(usMarket, ["SF Bay Area"], ["tx"]), false);
  assert.equal(matches(usMarket, ["Austin, TX"], ["ny"]), false);
  assert.equal(matches(usMarket, ["Austin, TX"], ["tx"]), true);
});

test("saved Census group keys expand to their state keys", () => {
  const grouped = {
    location_regions: {
      ca: ["California"],
      ny: ["New York"],
      tx: ["Texas"],
    },
    location_groups: {
      west: ["ca"],
      northeast: ["ny"],
      south: ["tx"],
    },
  } as unknown as Market;
  assert.deepEqual(selectedRegions(profile(["west"]), grouped), ["ca"]);
  assert.deepEqual(selectedRegions(profile(["west", "tx", "west"]), grouped), ["ca", "tx"]);
  assert.deepEqual(selectedRegions(profile(["northeast", "ca"]), grouped), ["ny", "ca"]);
  assert.deepEqual(selectedRegions(profile(["bogus"]), grouped), []);
});

test("postal codes match whole location segments and guard country-code collisions", () => {
  const usJob = (locations: string[]) => ({
    id: "code-job",
    source: "test",
    company: "Acme",
    title: "Engineering Manager",
    url: "https://example.com/code",
    locations,
    remote: false,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "US",
  });
  assert.equal(jobAllowedInMarket(usJob(["Ann Arbor, MI"]), usMarket), true);
  assert.equal(jobAllowedInMarket(usJob(["Ann Arbor, MI, USA"]), usMarket), true);
  assert.equal(jobAllowedInMarket(usJob(["Ann Arbor, Michigan"]), usMarket), true);
  assert.equal(jobMatchesRegions(usJob(["Ann Arbor, MI"]), ["mi"], usMarket), true);
  assert.equal(jobMatchesRegions(usJob(["Ann Arbor, MI"]), ["ca"], usMarket), false);

  // Miami is not MI: only a whole segment can be a code.
  assert.equal(jobMatchesRegions(usJob(["Miami, FL"]), ["mi"], usMarket), false);
  assert.equal(jobMatchesRegions(usJob(["Miami, FL"]), ["fl"], usMarket), true);

  // Country-code collisions need a recognized city/state first.
  assert.equal(jobAllowedInMarket(usJob(["Berlin, DE"]), usMarket), false);
  assert.equal(jobAllowedInMarket(usJob(["Toronto, CA"]), usMarket), false);
  assert.equal(jobAllowedInMarket(usJob(["Tel Aviv, IL"]), usMarket), false);
  assert.equal(jobAllowedInMarket(usJob(["Naperville, IL"]), usMarket), false);
  assert.equal(jobAllowedInMarket(usJob(["Chicago, IL"]), usMarket), true);
  assert.equal(jobMatchesRegions(usJob(["Chicago, IL"]), ["il"], usMarket), true);
  assert.equal(jobMatchesRegions(usJob(["Chicago, IL"]), ["tx"], usMarket), false);
  // IL is not a market-level code match; Israel postings stay out of the US.
  assert.equal(jobAllowedInMarket(usJob(["Tel Aviv, IL"]), usMarket), false);
});
