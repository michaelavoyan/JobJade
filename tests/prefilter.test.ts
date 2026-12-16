import { test } from "node:test";
import assert from "node:assert/strict";
import { prefilterJobs } from "../src/engine/filter/prefilter.ts";
import type { Market, Profile, Track } from "../src/engine/config.ts";
import type { RunPlan } from "../src/engine/plan.ts";
import type { Job } from "../src/engine/types.ts";

const market = {
  country: "IL",
  currency: "ILS",
  comp_period: "month",
  sources: {},
  clearance_patterns: [],
  exclude_title_patterns: ["\\brecruiter\\b"],
  city_aliases: { "Tel Aviv": "Tel Aviv" },
  currency_markers: {},
  country_names: ["Israel"],
  remote_deny_regions: [],
} as unknown as Market;

const profile = {
  comp_floor: null,
} as unknown as Profile;

const track = {
  key: "b_senior_em",
  label: "Engineering Manager",
  title_include: ["engineering manager", "team lead"],
} as unknown as Track;

const plan = {
  field: { excludeTitles: ["sales"] },
  tracks: [track],
} as unknown as RunPlan;

function job(over: Partial<Job> = {}): Job {
  return {
    id: "a",
    source: "test",
    company: "Acme",
    title: "Engineering Manager",
    url: "https://example.com/a",
    locations: ["Tel Aviv"],
    remote: false,
    description: "A role.",
    lang: "en",
    country: "IL",
    ...over,
  };
}

const context = { plan, profile, market, tracks: [track] };

test("an on-site posting in another country never reaches the model", () => {
  const { keep, rejected } = prefilterJobs([job({ country: "US" })], context);
  assert.equal(keep.length, 0);
  assert.equal(rejected[0].reason, "other-country");
});

test("a remote posting abroad is kept", () => {
  const { keep } = prefilterJobs([job({ country: "US", remote: true })], context);
  assert.equal(keep.length, 1);
});

test("an on-site posting with a foreign location is dropped even when built for this market", () => {
  const { keep, rejected } = prefilterJobs(
    [job({ country: "IL", locations: ["London, United Kingdom"], remote: false })],
    context,
  );
  assert.equal(keep.length, 0);
  assert.equal(rejected[0].reason, "other-country");
});

test("a remote posting with a foreign location is kept", () => {
  const { keep } = prefilterJobs(
    [job({ country: "IL", locations: ["New York, NY"], remote: true })],
    context,
  );
  assert.equal(keep.length, 1);
});

test("a Hebrew city name canonicalises to the market", () => {
  const hebrew = {
    ...market,
    city_aliases: { "Tel Aviv": "Tel Aviv", "תל אביב": "Tel Aviv" },
  } as unknown as Market;
  const { keep } = prefilterJobs(
    [job({ locations: ["Tel Aviv"] })],
    { ...context, market: hebrew },
  );
  assert.equal(keep.length, 1);
});

test("an Israeli city or country mention keeps a posting", () => {
  const { keep } = prefilterJobs(
    [
      job({ locations: ["Haifa, Israel"] }),
      job({ id: "b", title: "Platform Lead", locations: ["Tel Aviv, IL"] }),
    ],
    context,
  );
  assert.deepEqual(keep.map((entry) => entry.id), ["a", "b"]);
});

test("a title the plan excludes is dropped", () => {
  const { rejected } = prefilterJobs([job({ title: "Sales Manager" })], context);
  assert.equal(rejected[0].reason, "excluded-title");
});

test("a market title pattern drops the posting", () => {
  const { rejected } = prefilterJobs([job({ title: "Technical Recruiter" })], context);
  assert.equal(rejected[0].reason, "excluded-title");
});

test("the same opening is kept once", () => {
  const { keep, rejected } = prefilterJobs(
    [job({ id: "a" }), job({ id: "b", url: "https://example.com/b" })],
    context,
  );
  assert.deepEqual(keep.map((entry) => entry.id), ["a"]);
  assert.equal(rejected[0].reason, "duplicate");
});

test("a known pay floor drops a lower posting", () => {
  const withFloor = {
    ...profile,
    comp_floor: { amount: 30_000, period: "month" },
  } as unknown as Profile;
  const { rejected } = prefilterJobs(
    [job({ comp: { amount: 20_000, currency: "ILS", period: "month" } })],
    { ...context, profile: withFloor },
  );
  assert.equal(rejected[0].reason, "below-pay-floor");
});

test("the best signal is scored first", () => {
  const strong = job({ id: "strong", title: "Engineering Manager", locations: ["Tel Aviv"] });
  const weak = job({
    id: "weak",
    title: "Operations Lead",
    locations: ["Haifa"],
    remote: true,
  });
  const { keep } = prefilterJobs([weak, strong], context);
  assert.deepEqual(keep.map((entry) => entry.id), ["strong", "weak"]);
});
