import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { templatesDir } from "../src/engine/util.ts";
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
    hybrid: false,
    description: "A role.",
    lang: "en",
    country: "IL",
    ...over,
  };
}

const context = { plan, profile, market, tracks: [track] };

const usMarket = parse(
  readFileSync(join(templatesDir(), "market.us.yaml"), "utf8"),
) as unknown as Market;

test("an on-site posting in another country never reaches the model", () => {
  const { keep, rejected } = prefilterJobs([job({ country: "US" })], context);
  assert.equal(keep.length, 0);
  assert.equal(rejected[0].reason, "other-country");
});

test("a remote posting from another country is dropped", () => {
  const { keep, rejected } = prefilterJobs(
    [job({ country: "US", locations: ["New York, NY"], remote: true })],
    context,
  );
  assert.equal(keep.length, 0);
  assert.equal(rejected[0].reason, "other-country");
});

test("an on-site posting with a foreign location is dropped even when built for this market", () => {
  const { keep, rejected } = prefilterJobs(
    [job({ country: "IL", locations: ["London, United Kingdom"], remote: false })],
    context,
  );
  assert.equal(keep.length, 0);
  assert.equal(rejected[0].reason, "other-country");
});

test("a remote posting with a foreign location is dropped regardless of the area preference", () => {
  const foreign = [
    job({ id: "foreign", country: "IL", locations: ["New York, NY"], remote: true }),
    job({ id: "generic", country: "IL", locations: ["Worldwide remote"], remote: true }),
    job({ id: "remote", country: "IL", locations: ["Remote"], remote: true }),
  ];
  const off = prefilterJobs(foreign, context);
  assert.equal(off.keep.length, 0);
  assert.ok(off.rejected.every((entry) => entry.reason === "other-country"));

  const allowedProfile = {
    ...profile,
    locations: {
      allowed: [],
      regions: [],
      remote_ok: true,
      hybrid_ok: true,
      onsite_only_ok: false,
      remote_abroad_ok: true,
    },
  } as unknown as Profile;
  const on = prefilterJobs(foreign, { ...context, profile: allowedProfile });
  assert.equal(on.keep.length, 0, "the legacy area preference never lifts the country boundary");
  assert.ok(on.rejected.every((entry) => entry.reason === "other-country"));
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
    locations: ["Tel Aviv"],
    remote: true,
    hybrid: false,
  });
  const { keep } = prefilterJobs([weak, strong], context);
  assert.deepEqual(keep.map((entry) => entry.id), ["strong", "weak"]);
});

test("US locations keep country-evidenced remote roles and drop foreign or global remote roles", () => {
  const us = { ...context, market: usMarket };
  const jobs = [
    job({ id: "ny", country: "US", locations: ["New York"] }),
    job({ id: "london", country: "US", locations: ["London, United Kingdom"] }),
    job({ id: "emea", country: "US", company: "EmeaCo", locations: ["Remote - EMEA"], remote: true }),
    job({ id: "us-remote", country: "US", company: "UsCo", locations: ["Remote - US"], remote: true }),
    job({ id: "world", country: "US", company: "WorldCo", locations: ["Worldwide remote"], remote: true }),
    job({ id: "remote", country: "US", company: "GenericCo", locations: ["Remote"], remote: true }),
  ];
  const { keep, rejected } = prefilterJobs(jobs, us);
  assert.deepEqual(keep.map((entry) => entry.id).sort(), ["ny", "us-remote"]);
  assert.ok(rejected.every((entry) => entry.reason === "other-country"));

  const remoteAbroad = {
    ...profile,
    locations: {
      allowed: [],
      regions: [],
      remote_ok: true,
      hybrid_ok: true,
      onsite_only_ok: false,
      remote_abroad_ok: true,
    },
  } as unknown as Profile;
  const opened = prefilterJobs(jobs, { ...us, profile: remoteAbroad });
  assert.deepEqual(opened.keep.map((entry) => entry.id).sort(), ["ny", "us-remote"]);
  assert.deepEqual(
    opened.rejected.map((entry) => entry.job.id).sort(),
    ["emea", "london", "remote", "world"],
  );
});

test("US clearance and citizenship requirements drop postings when authorization must pass", () => {
  const requires = { ...profile, authorization_must_pass: true } as unknown as Profile;
  const notRequired = { ...profile, authorization_must_pass: false } as unknown as Profile;
  const clearance = job({
    id: "clearance",
    country: "US",
    locations: ["New York"],
    title: "Security Engineering Manager",
    description: "This role requires an active security clearance.",
  });
  const sponsor = job({
    id: "sponsor",
    country: "US",
    locations: ["New York"],
    title: "Platform Engineering Manager",
    description: "Visa sponsorship is available.",
  });
  const us = { ...context, market: usMarket };

  const blocked = prefilterJobs([clearance, sponsor], { ...us, profile: requires });
  assert.deepEqual(blocked.keep.map((entry) => entry.id), ["sponsor"]);
  assert.equal(blocked.rejected[0].reason, "authorization");

  const allowed = prefilterJobs([clearance, sponsor], { ...us, profile: notRequired });
  assert.deepEqual(allowed.keep.map((entry) => entry.id).sort(), ["clearance", "sponsor"]);
});

test("a US annual pay floor is compared monthly", () => {
  const floor = { ...profile, comp_floor: { amount: 150_000, currency: "USD", period: "year" } } as unknown as Profile;
  const low = job({
    id: "low",
    country: "US",
    locations: ["New York"],
    title: "Low Engineering Manager",
    comp: { amount: 100_000, currency: "USD", period: "year" },
  });
  const high = job({
    id: "high",
    country: "US",
    locations: ["New York"],
    title: "High Engineering Manager",
    comp: { amount: 180_000, currency: "USD", period: "year" },
  });
  const result = prefilterJobs([low, high], { ...context, market: usMarket, profile: floor });
  assert.deepEqual(result.keep.map((entry) => entry.id), ["high"]);
  assert.equal(result.rejected[0].reason, "below-pay-floor");
});

test("US state names and expanded cities are recognized without matching foreign state codes", () => {
  const { keep, rejected } = prefilterJobs(
    [
      job({ id: "houston", country: "US", company: "HoustonCo", locations: ["Houston, TX"] }),
      job({ id: "lubbock", country: "US", company: "LubbockCo", locations: ["Lubbock, Texas"] }),
      job({ id: "berlin", country: "US", company: "BerlinCo", locations: ["Berlin, DE"] }),
    ],
    { ...context, market: usMarket },
  );
  assert.deepEqual(keep.map((entry) => entry.id).sort(), ["houston", "lubbock"]);
  assert.equal(rejected[0].reason, "other-country");
});

test("selected areas drop known locations outside them; remote outside areas needs the preference", () => {
  const regionMarket = {
    ...market,
    country_names: ["Israel"],
    city_aliases: {
      "Tel Aviv": "Tel Aviv",
      "Haifa": "Haifa",
      "Beersheba": "Beersheba",
      "Mystery Town": "Mystery Town",
    },
    location_regions: {
      center: ["Tel Aviv"],
      north: ["Haifa"],
      south: ["Beersheba"],
      jerusalem: ["Jerusalem"],
    },
  } as unknown as Market;
  const withAreas = {
    ...profile,
    locations: { allowed: [], regions: ["center"], remote_ok: true, hybrid_ok: true, onsite_only_ok: false },
  } as unknown as Profile;
  const regionContext = { ...context, market: regionMarket, profile: withAreas };
  const jobs = [
    job({ id: "center", title: "Role Center", locations: ["Tel Aviv"] }),
    job({ id: "north", title: "Role North", locations: ["Haifa"] }),
    job({ id: "south", title: "Role South", locations: ["Beersheba"] }),
    job({ id: "remote", title: "Role Remote", locations: ["Haifa"], remote: true }),
    job({ id: "israel", title: "Role Israel", locations: ["Israel"] }),
    job({ id: "unknown-city", title: "Role Unknown", locations: ["Mystery Town"] }),
    job({ id: "multi", title: "Role Multi", locations: ["Haifa", "Tel Aviv"] }),
  ];
  const { keep, rejected } = prefilterJobs(jobs, regionContext);
  assert.deepEqual(keep.map((entry) => entry.id).sort(), ["center", "israel", "multi", "unknown-city"]);
  assert.deepEqual(rejected.map((entry) => [entry.job.id, entry.reason]).sort(), [
    ["north", "outside-region"],
    ["remote", "outside-region"],
    ["south", "outside-region"],
  ]);

  const withRemoteAbroad = {
    ...profile,
    locations: {
      allowed: [],
      regions: ["center"],
      remote_ok: true,
      hybrid_ok: true,
      onsite_only_ok: false,
      remote_abroad_ok: true,
    },
  } as unknown as Profile;
  const opened = prefilterJobs(jobs, { ...regionContext, profile: withRemoteAbroad });
  assert.deepEqual(opened.keep.map((entry) => entry.id).sort(), [
    "center",
    "israel",
    "multi",
    "remote",
    "unknown-city",
  ]);
  assert.deepEqual(opened.rejected.map((entry) => [entry.job.id, entry.reason]).sort(), [
    ["north", "outside-region"],
    ["south", "outside-region"],
  ]);
});

test("US postal codes are accepted and participate in the state area filter", () => {
  const us = parse(readFileSync(join(templatesDir(), "market.us.yaml"), "utf8")) as unknown as Market;
  const jobs = [
    job({ id: "ann-arbor", title: "Role Ann Arbor", country: "US", locations: ["Ann Arbor, MI"] }),
    job({ id: "miami", title: "Role Miami", country: "US", locations: ["Miami, FL"] }),
    job({ id: "berlin", title: "Role Berlin", country: "US", locations: ["Berlin, DE"] }),
  ];
  const base = { ...context, market: us };
  const all = prefilterJobs(jobs, base);
  assert.deepEqual(all.keep.map((entry) => entry.id).sort(), ["ann-arbor", "miami"]);
  assert.deepEqual(all.rejected.map((entry) => entry.job.id), ["berlin"]);

  const profiles = (regions: string[]) =>
    ({
      ...profile,
      locations: {
        allowed: [],
        regions,
        remote_ok: true,
        hybrid_ok: true,
        onsite_only_ok: false,
        remote_abroad_ok: false,
      },
    }) as unknown as Profile;

  const michigan = prefilterJobs(jobs, { ...base, profile: profiles(["mi"]) });
  assert.deepEqual(michigan.keep.map((entry) => entry.id), ["ann-arbor"]);
  assert.deepEqual(michigan.rejected.map((entry) => [entry.job.id, entry.reason]), [
    ["miami", "outside-region"],
    ["berlin", "other-country"],
  ]);

  const florida = prefilterJobs(jobs, { ...base, profile: profiles(["fl"]) });
  assert.deepEqual(florida.keep.map((entry) => entry.id), ["miami"]);
  assert.deepEqual(florida.rejected.map((entry) => [entry.job.id, entry.reason]), [
    ["ann-arbor", "outside-region"],
    ["berlin", "other-country"],
  ]);
});

test("no selected areas or a city outside the configured regions keeps postings", () => {
  const regionMarket = {
    ...market,
    country_names: ["Israel"],
    city_aliases: { "Tel Aviv": "Tel Aviv", "Haifa": "Haifa" },
    location_regions: { center: ["Tel Aviv"], north: ["Haifa"] },
  } as unknown as Market;
  const jobs = [
    job({ id: "ta", title: "Role Center", locations: ["Tel Aviv"] }),
    job({ id: "haifa", title: "Role North", locations: ["Haifa"] }),
  ];
  const empty = prefilterJobs(jobs, { ...context, market: regionMarket });
  assert.deepEqual(empty.keep.map((entry) => entry.id).sort(), ["haifa", "ta"]);
  assert.equal(empty.rejected.length, 0);

  const both = {
    ...profile,
    locations: { allowed: [], regions: ["center", "north"], remote_ok: true, hybrid_ok: true, onsite_only_ok: false },
  } as unknown as Profile;
  const selected = prefilterJobs(jobs, { ...context, market: regionMarket, profile: both });
  assert.deepEqual(selected.keep.map((entry) => entry.id).sort(), ["haifa", "ta"]);
});

test("US state areas filter known US postings; remote outside areas needs the preference", () => {
  const us = parse(readFileSync(join(templatesDir(), "market.us.yaml"), "utf8")) as unknown as Market;
  const withNortheast = {
    ...profile,
    locations: {
      allowed: [],
      regions: ["ny", "ma"],
      remote_ok: true,
      hybrid_ok: true,
      onsite_only_ok: false,
      remote_abroad_ok: false,
    },
  } as unknown as Profile;
  const jobs = [
    job({ id: "ny", title: "Role NY", country: "US", locations: ["New York"] }),
    job({ id: "boston", title: "Role Boston", country: "US", locations: ["Boston, MA"] }),
    job({ id: "austin", title: "Role Austin", country: "US", locations: ["Austin, TX"] }),
    job({ id: "remote", title: "Role Remote", country: "US", locations: ["Austin"], remote: true }),
    job({ id: "unknown", title: "Role US", country: "US", locations: ["United States"] }),
  ];
  const usContext = { ...context, market: us, profile: withNortheast };
  const { keep, rejected } = prefilterJobs(jobs, usContext);
  assert.deepEqual(keep.map((entry) => entry.id).sort(), ["boston", "ny", "unknown"]);
  assert.deepEqual(rejected.map((entry) => [entry.job.id, entry.reason]).sort(), [
    ["austin", "outside-region"],
    ["remote", "outside-region"],
  ]);

  const withRemoteAbroad = {
    ...withNortheast,
    locations: { ...withNortheast.locations, remote_abroad_ok: true },
  } as unknown as Profile;
  const opened = prefilterJobs(jobs, { ...usContext, profile: withRemoteAbroad });
  assert.deepEqual(opened.keep.map((entry) => entry.id).sort(), [
    "boston",
    "ny",
    "remote",
    "unknown",
  ]);
  assert.deepEqual(opened.rejected.map((entry) => [entry.job.id, entry.reason]), [
    ["austin", "outside-region"],
  ]);
});
