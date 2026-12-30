import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { configDir, setConfigDir, templatesDir } from "../src/engine/util.ts";
import {
  FIELDS,
  enabledTracksForField,
  enabledTracksForFields,
  fieldsForProfile,
  fieldsWithTracks,
  invalidFieldSelection,
  loadMarket,
  loadProfile,
  loadTracks,
  loadTracksDebug,
  marketHeader,
  profileHash,
  tracksForField,
} from "../src/engine/config.ts";
import type { Profile, Track } from "../src/engine/config.ts";
import { MAX_INTEREST_LENGTH, MAX_INTERESTS } from "../src/shared/profile.ts";

function template(name: string): Record<string, unknown> {
  return parse(readFileSync(join(templatesDir(), name), "utf8")) as Record<string, unknown>;
}

test("config dir defaults to <repo>/config", () => {
  assert.equal(configDir(), resolve(import.meta.dirname, "..", "config"));
});

test("setConfigDir resolves relative paths against the working directory", () => {
  const before = configDir();
  setConfigDir("some/other/dir");
  assert.equal(configDir(), resolve(process.cwd(), "some/other/dir"));
  setConfigDir(before);
  assert.equal(configDir(), before);
});

test("templates ship every config file the tool needs", () => {
  const files = readdirSync(templatesDir());
  for (const name of [
    "profile.yaml",
    "market.il.yaml",
    "market.us.yaml",
  ]) {
    assert.ok(files.includes(name), `missing template: ${name}`);
  }
});

test("no company file is shipped", () => {
  const files = readdirSync(templatesDir());
  assert.ok(!files.includes("companies.yaml"), "the tenant directory lives in the database");
});

test("every market template declares the required fields", () => {
  const markets = readdirSync(templatesDir()).filter((f) => /^market\..+\.yaml$/.test(f));
  assert.ok(markets.length >= 2);

  for (const file of markets) {
    const m = template(file);
    const code = file.replace(/^market\./, "").replace(/\.yaml$/, "");
    assert.equal(m.country, code.toUpperCase(), `${file}: country must match its name`);
    assert.ok(m.currency, `${file}: currency is required`);
    assert.ok(m.comp_period, `${file}: comp_period is required`);
    assert.equal(typeof m.market_label, "string", `${file}: market_label is required`);
    assert.ok(
      m.launch_state === "public" || m.launch_state === "debug",
      `${file}: launch_state must be public or debug`,
    );
    assert.ok(
      Object.keys(m.currency_markers as object).length > 0,
      `${file}: currency_markers is required`,
    );
  }
});

test("market templates use the right salary period", () => {
  assert.equal(template("market.il.yaml").comp_period, "month");
  assert.equal(template("market.us.yaml").comp_period, "year");
});

test("every configured regex compiles", () => {
  for (const file of ["market.il.yaml", "market.us.yaml"]) {
    const m = template(file);
    for (const key of ["clearance_patterns", "exclude_title_patterns"]) {
      for (const pattern of (m[key] as string[]) ?? []) {
        assert.doesNotThrow(
          () => new RegExp(pattern, "i"),
          `${file}: bad ${key} pattern "${pattern}"`,
        );
      }
    }
  }
});

test("markets inherit the full segment taxonomy and can narrow it", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-market-segments-"));
  try {
    copyFileSync(join(templatesDir(), "market.il.yaml"), join(dir, "market.yaml"));
    setConfigDir(dir);
    const all = loadMarket().segments ?? [];
    assert.ok(all.includes("tech") && all.includes("food") && all.length >= 10);

    writeFileSync(
      join(dir, "market.yaml"),
      readFileSync(join(dir, "market.yaml"), "utf8") + "\nsegments: [Food, retail, unknown]\n",
    );
    assert.deepEqual(loadMarket().segments, ["food", "retail"]);
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("city aliases are unambiguous enough to be safe as substrings", () => {
  for (const file of ["market.il.yaml", "market.us.yaml"]) {
    const aliases = (template(file).city_aliases ?? {}) as Record<string, string>;
    for (const alias of Object.keys(aliases)) {
      assert.ok(alias.length >= 3, `${file}: alias "${alias}" is too short for substring matching`);
    }
  }
});

// A fresh clone has no config/: init creates it. The suite must still pass.
const hasConfig = existsSync(join(configDir(), "market.yaml"));

test("marketHeader reports the active market for proxied requests", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-market-header-"));
  try {
    copyFileSync(join(templatesDir(), "market.us.yaml"), join(dir, "market.yaml"));
    setConfigDir(dir);
    assert.deepEqual(marketHeader(), { "x-jobjade-market": "us" });
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an older market.yaml without location_regions inherits the template areas", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-old-market-"));
  try {
    writeFileSync(
      join(dir, "market.yaml"),
      [
        "country: IL",
        "currency: ILS",
        "comp_period: month",
        "country_names: [Israel]",
        "currency_markers: { ILS: ['₪'] }",
        "sources: {}",
        "clearance_patterns: []",
        "exclude_title_patterns: []",
        "city_aliases: { \"Tel Aviv\": \"Tel Aviv\" }",
        "remote_deny_regions: []",
      ].join("\n"),
      "utf8",
    );
    setConfigDir(dir);
    const market = loadMarket();
    assert.deepEqual(Object.keys(market.location_regions ?? {}), [
      "center",
      "north",
      "south",
      "jerusalem",
    ]);
    assert.deepEqual(market.location_groups, {});
    assert.deepEqual(market.location_codes, {});
    assert.ok(market.location_regions?.center.includes("Tel Aviv"));
    assert.deepEqual(market.location_labels, {
      center: "Center",
      north: "North",
      south: "South",
      jerusalem: "Jerusalem",
    });
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an older US market.yaml with Census region keys migrates to state areas", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-old-us-market-"));
  try {
    writeFileSync(
      join(dir, "market.yaml"),
      [
        "country: US",
        "currency: USD",
        "comp_period: year",
        "country_names: [United States]",
        "currency_markers: { USD: ['$'] }",
        "sources: {}",
        "clearance_patterns: []",
        "exclude_title_patterns: []",
        "city_aliases: { \"Portland\": \"Portland\" }",
        "location_regions: { northeast: [\"Maine\"], midwest: [\"Kansas\"], south: [\"Texas\"], west: [\"Oregon\"] }",
        "remote_deny_regions: []",
      ].join("\n"),
      "utf8",
    );
    setConfigDir(dir);
    const market = loadMarket();
    assert.deepEqual(Object.keys(market.location_groups ?? {}), [
      "northeast",
      "midwest",
      "south",
      "west",
    ]);
    assert.equal(Object.keys(market.location_regions ?? {}).length, 51);
    assert.ok(market.location_regions?.ca.includes("California"));
    assert.ok(market.location_groups?.northeast.includes("me"));
    assert.ok(market.location_ambiguous?.includes("Portland"));
    assert.ok(market.location_ambiguous?.includes("Kansas City"));
    assert.equal(market.location_labels?.ca, "California");
    assert.equal(market.location_labels?.northeast, "Northeast");
    assert.equal(market.location_codes?.MI, "mi");
    assert.equal(Object.keys(market.location_codes ?? {}).length, 51);
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a custom US state area config keeps its keys and inherits filtered groups", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-custom-us-market-"));
  try {
    writeFileSync(
      join(dir, "market.yaml"),
      [
        "country: US",
        "currency: USD",
        "comp_period: year",
        "country_names: [United States]",
        "currency_markers: { USD: ['$'] }",
        "sources: {}",
        "clearance_patterns: []",
        "exclude_title_patterns: []",
        "city_aliases: { \"Austin\": \"Austin\" }",
        "location_regions: { ca: [\"California\"], tx: [\"Austin\"] }",
        "remote_deny_regions: []",
      ].join("\n"),
      "utf8",
    );
    setConfigDir(dir);
    const market = loadMarket();
    assert.deepEqual(market.location_regions, { ca: ["California"], tx: ["Austin"] });
    assert.deepEqual(market.location_groups, { south: ["tx"], west: ["ca"] });
    assert.ok(market.location_ambiguous?.includes("Portland"));
    assert.equal(market.location_labels?.ca, "California");
    assert.equal(market.location_labels?.tx, "Texas");
    assert.deepEqual(market.location_codes, { CA: "ca", TX: "tx" });
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("profile locations default remote_abroad_ok to false and preserve true", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-remote-abroad-"));
  const baseProfile = [
    "name: Test Candidate",
    "field: it",
    "experience: { total_years: 12, management_years: 4 }",
    "domains: [mobile]",
    "stack: [Kotlin]",
  ];
  try {
    writeFileSync(
      join(dir, "profile.yaml"),
      [...baseProfile, "locations: { allowed: [], regions: [] }"].join("\n"),
      "utf8",
    );
    setConfigDir(dir);
    assert.equal(loadProfile().locations.remote_abroad_ok, false);

    writeFileSync(
      join(dir, "profile.yaml"),
      [...baseProfile, "locations: { allowed: [], regions: [], remote_abroad_ok: true }"].join("\n"),
      "utf8",
    );
    assert.equal(loadProfile().locations.remote_abroad_ok, true);
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("profile load normalizes legacy over-limit interests", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-interests-"));
  try {
    const long = "x".repeat(MAX_INTEREST_LENGTH + 10);
    const legacy = Array.from({ length: MAX_INTERESTS + 2 }, (_, i) => `Topic ${i}`);
    writeFileSync(
      join(dir, "profile.yaml"),
      [
        "name: Test Candidate",
        "field: it",
        "experience: { total_years: 12, management_years: 4 }",
        "domains: [mobile]",
        "stack: [Kotlin]",
        `interests: ["  Topic 0  ", "topic 0", "${long}", ${legacy
          .slice(1)
          .map((value) => `"${value}"`)
          .join(", ")}]`,
      ].join("\n"),
      "utf8",
    );
    setConfigDir(dir);
    const profile = loadProfile();
    assert.equal(profile.interests.length, MAX_INTERESTS);
    assert.equal(profile.interests[0], "Topic 0");
    assert.equal(profile.interests[1], long.slice(0, MAX_INTEREST_LENGTH));
    assert.equal(profile.interests[2], "Topic 1");
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tracks diagnostics report missing, default version and disabled tracks", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-tracks-debug-"));
  try {
    setConfigDir(dir);
    assert.equal(loadTracksDebug(), null);
    writeFileSync(
      join(dir, "tracks.yaml"),
      [
        "tracks:",
        "  a:",
        "    title_include: [manager, lead]",
        "  b:",
        "    enabled: false",
        "    title_include: [director]",
      ].join("\n"),
      "utf8",
    );
    assert.deepEqual(loadTracksDebug(), {
      version: 1,
      tracks: [
        { key: "a", includes: 2, enabled: true },
        { key: "b", includes: 1, enabled: false },
      ],
    });
    writeFileSync(
      join(dir, "tracks.yaml"),
      "version: 3\ntracks:\n  c:\n    title_include: []\n",
      "utf8",
    );
    assert.deepEqual(loadTracksDebug(), {
      version: 3,
      tracks: [{ key: "c", includes: 0, enabled: true }],
    });
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the active market config is valid", { skip: hasConfig ? false : "no config directory yet" }, () => {
  const market = loadMarket();
  assert.ok(market.country);
  assert.ok(market.currency);
  assert.ok(market.comp_period);
  assert.ok(Object.keys(market.currency_markers).length > 0);
});

/** A disposable config dir holding one tracks file. */
function withTracks(yaml: string, run: () => void) {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-fields-"));
  const before = configDir();
  writeFileSync(join(dir, "tracks.yaml"), yaml, "utf8");
  setConfigDir(dir);
  try {
    run();
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a track without a field belongs to the default field", () => {
  withTracks("tracks:\n  b:\n    label: B\n    title_include: [manager]\n", () => {
    const [track] = loadTracks();
    assert.equal(track.field, "it");
  });
});

test("a track can name a custom field outside the preset catalog", () => {
  withTracks("tracks:\n  b:\n    field: Nursing_Leadership\n    label: B\n", () => {
    const [track] = loadTracks();
    assert.equal(track.field, "nursing_leadership");
  });
});

test("selection keeps the tracks of one field and refuses an empty field", () => {
  const tracks: Track[] = [
    {
      key: "b",
      label: "B",
      enabled: true,
      weight: 1,
      order: 1,
      brief: "",
      title_include: ["manager"],
      title_exclude: [],
      field: "it",
    },
    {
      key: "p",
      label: "P",
      enabled: true,
      weight: 1,
      order: 2,
      brief: "",
      title_include: ["product manager"],
      title_exclude: [],
      field: "other",
    },
  ];

  assert.deepEqual(tracksForField(tracks, "it").map((t) => t.key), ["b"]);
  assert.deepEqual(tracksForField(tracks, "other").map((t) => t.key), ["p"]);
  assert.deepEqual(enabledTracksForField(tracks, "it").map((t) => t.key), ["b"]);
  assert.throws(() => enabledTracksForField(tracks, "empty"), /no enabled track for field "empty"/);
});

test("the score hash changes when the field changes", () => {
  const profile = {
    name: "Test",
    country: "IL",
    experience: { total_years: 10, management_years: 2 },
    domains: ["mobile"],
    stack: ["Kotlin"],
    ai_practice: [],
    people_management: [],
    locations: { allowed: ["Tel Aviv"], regions: [], remote_ok: true },
  } as unknown as Profile;

  const tracks: Track[] = [
    {
      key: "b",
      label: "B",
      enabled: true,
      weight: 1,
      order: 1,
      brief: "leads a team",
      title_include: ["manager"],
      title_exclude: [],
      field: "it",
    },
  ];

  const it = profileHash({ ...profile, field: "it" }, tracks);
  const other = profileHash({ ...profile, field: "other" }, tracks);
  assert.notEqual(it, other);
});

test("a profile keeps its primary field even when the plan detected a custom one", () => {
  assert.deepEqual(fieldsForProfile({ field: "product" }), ["product"]);
  assert.deepEqual(
    fieldsForProfile({ field: "product", also_fields: ["sales", "finance"] }),
    ["product", "sales", "finance"],
  );
  assert.deepEqual(
    fieldsForProfile({ field: "product", also_fields: ["product", "sales", "nope"] }),
    ["product", "sales", "nope"],
    "adjacent ids are deduplicated but not limited to starter presets",
  );
  assert.deepEqual(fieldsForProfile({ field: "nursing_leadership" }), ["nursing_leadership"]);
  assert.deepEqual(fieldsForProfile({ field: "  " }), ["it"]);
  assert.deepEqual(fieldsForProfile({}), ["it"]);
});

test("the preset field catalog covers broad professions as fallback starters", () => {
  assert.ok(FIELDS.length >= 20, "broad starter presets are available");
  assert.equal(new Set(FIELDS.map((field) => field.id)).size, FIELDS.length);
  assert.equal(FIELDS[0].id, "it");
  for (const field of FIELDS) {
    assert.ok(field.label.trim(), `${field.id} has a label`);
    assert.ok(field.context.trim(), `${field.id} has a context`);
    assert.ok(field.excludeTitles.length > 0, `${field.id} has exclusions`);
  }
  assert.ok(FIELDS.some((field) => field.id === "healthcare"));
  assert.equal(invalidFieldSelection("healthcare", []), null);
});

test("fieldsWithTracks includes custom plan fields without catalog entries", () => {
  const tracks: Track[] = [
    { key: "a", label: "A", enabled: true, weight: 1, order: 1, brief: "", title_include: [], title_exclude: [], field: "nursing_leadership" },
    { key: "b", label: "B", enabled: false, weight: 1, order: 2, brief: "", title_include: [], title_exclude: [], field: "nursing_leadership" },
    { key: "c", label: "C", enabled: true, weight: 1, order: 3, brief: "", title_include: [], title_exclude: [], field: "product" },
  ];
  assert.deepEqual(
    fieldsWithTracks(tracks).map((field) => [field.id, field.label]),
    [
      ["nursing_leadership", "nursing leadership"],
      ["product", "Product & Design"],
    ],
  );
});

test("selection covers every track of every chosen field", () => {
  const tracks: Track[] = [
    { key: "b", label: "B", enabled: true, weight: 1, order: 1, brief: "", title_include: [], title_exclude: [], field: "it" },
    { key: "p", label: "P", enabled: true, weight: 1, order: 2, brief: "", title_include: [], title_exclude: [], field: "product" },
    { key: "s", label: "S", enabled: true, weight: 1, order: 3, brief: "", title_include: [], title_exclude: [], field: "sales" },
  ];
  assert.deepEqual(
    enabledTracksForFields(tracks, ["it", "product"]).map((t) => t.key),
    ["b", "p"],
  );
  assert.deepEqual(enabledTracksForFields(tracks, ["sales"]).map((t) => t.key), ["s"]);
  assert.throws(() => enabledTracksForFields(tracks, ["finance"]), /no enabled track/);
});

test("the field write path validates adjacency", () => {
  assert.equal(invalidFieldSelection("product", []), null);
  assert.equal(invalidFieldSelection("product", ["sales", "finance"]), null);
  assert.match(String(invalidFieldSelection("medicine", [])), /unsupported field/);
  assert.match(String(invalidFieldSelection("product", ["sales", "finance", "it"])), /at most two/);
  assert.match(String(invalidFieldSelection("product", ["product"])), /cannot also be adjacent/);
  assert.match(String(invalidFieldSelection("product", ["sales", "sales"])), /duplicate/);
  assert.match(String(invalidFieldSelection("product", ["nope"])), /unsupported field/);
});

test("the score hash changes when the adjacent fields change", () => {
  const profile = {
    name: "Test",
    country: "IL",
    experience: { total_years: 10, management_years: 2 },
    domains: ["mobile"],
    stack: ["Kotlin"],
    ai_practice: [],
    people_management: [],
    locations: { allowed: ["Tel Aviv"], regions: [], remote_ok: true },
  } as unknown as Profile;
  const tracks: Track[] = [
    { key: "b", label: "B", enabled: true, weight: 1, order: 1, brief: "leads", title_include: [], title_exclude: [], field: "it" },
  ];
  const a = profileHash({ ...profile, field: "product" }, tracks);
  const b = profileHash({ ...profile, field: "product", also_fields: ["sales"] }, tracks);
  assert.notEqual(a, b);
});

test("the score hash changes when a track's title lists change", () => {
  const profile = {
    name: "Test",
    country: "IL",
    experience: { total_years: 10, management_years: 2 },
    domains: [],
    stack: [],
    ai_practice: [],
    people_management: [],
    locations: { allowed: [], regions: [], remote_ok: true },
  } as unknown as Profile;
  const base: Track = {
    key: "b",
    label: "B",
    enabled: true,
    weight: 1,
    order: 1,
    brief: "leads",
    title_include: ["engineering manager"],
    title_exclude: [],
    field: "it",
  };
  const before = profileHash({ ...profile, field: "it" }, [base]);
  const after = profileHash({ ...profile, field: "it" }, [
    { ...base, title_include: ["engineering manager", "מנהל פיתוח"] },
  ]);
  assert.notEqual(before, after, "a new keyword must invalidate stored rejections and scores");
});

test("the US market is bounded for discovery and starts without keyed feeds", () => {
  const us = template("market.us.yaml") as {
    sources: Record<string, { enabled: boolean }>;
    city_aliases: Record<string, string>;
    region_names: string[];
    discovery_cities: string[];
  };
  const cities = new Set(us.discovery_cities);
  assert.ok(cities.size >= 15 && cities.size <= 30, `US discovery cities: ${cities.size}`);
  assert.equal(us.sources.adzuna.enabled, true, "Adzuna is enabled for US via proxy/env keys");
  assert.equal(us.sources.jooble.enabled, true, "Jooble is enabled for US via proxy/env keys");
  assert.equal(us.sources.usajobs.enabled, true, "USAJOBS is enabled for US via proxy/env keys");
  assert.equal(us.sources.comeet.enabled, false);
  assert.ok(us.region_names.includes("Texas"), "full US state names are configured");
  assert.ok(us.city_aliases.houston === "Houston", "major US cities beyond the original metros are configured");
});

test("the Israel market maps every city alias into a configured area", () => {
  const il = template("market.il.yaml") as {
    city_aliases: Record<string, string>;
    location_regions: Record<string, string[]>;
    location_labels: Record<string, string>;
    sources: Record<string, { enabled: boolean }>;
  };
  assert.equal(il.sources.usajobs.enabled, false, "USAJOBS is US-only");
  assert.deepEqual(Object.keys(il.location_regions), ["center", "north", "south", "jerusalem"]);
  assert.deepEqual(Object.keys(il.location_labels).sort(), Object.keys(il.location_regions).sort());
  const cities = new Set(Object.values(il.city_aliases));
  const assigned = Object.values(il.location_regions).flat();
  assert.equal(new Set(assigned).size, assigned.length, "no city is in two areas");
  for (const city of cities) assert.ok(assigned.includes(city), `${city} is assigned to an area`);
  for (const city of assigned) assert.ok(cities.has(city), `${city} is a configured city alias`);
});

test("the US market maps every state and city alias into a state under a Census group", () => {
  const us = template("market.us.yaml") as {
    region_names: string[];
    city_aliases: Record<string, string>;
    location_regions: Record<string, string[]>;
    location_groups: Record<string, string[]>;
    location_labels: Record<string, string>;
    location_codes: Record<string, string>;
    location_ambiguous: string[];
  };
  assert.deepEqual(Object.keys(us.location_groups), [
    "northeast",
    "midwest",
    "south",
    "west",
  ]);
  const stateKeys = Object.keys(us.location_regions);
  const labelled = [...stateKeys, ...Object.keys(us.location_groups)].sort();
  assert.deepEqual(Object.keys(us.location_labels).sort(), labelled);
  assert.equal(us.location_labels.ca, "California");
  assert.equal(us.location_labels.west, "West");
  assert.deepEqual(
    Object.keys(us.location_codes).sort(),
    stateKeys.map((key) => key.toUpperCase()).sort(),
  );
  for (const key of stateKeys) {
    assert.equal(us.location_codes[key.toUpperCase()], key, `${key} code maps to its area`);
  }
  assert.equal(stateKeys.length, 51, "50 states and DC are area keys");
  const grouped = Object.values(us.location_groups).flat();
  assert.equal(grouped.length, stateKeys.length);
  assert.deepEqual([...grouped].sort(), [...stateKeys].sort());
  for (const group of Object.values(us.location_groups)) assert.equal(new Set(group).size, group.length);

  const assigned = Object.values(us.location_regions).flat();
  const counts = new Map<string, number>();
  for (const place of assigned) counts.set(place, (counts.get(place) ?? 0) + 1);
  assert.equal(us.region_names.length, 51, "50 states and DC are configured");
  for (const state of us.region_names) {
    assert.equal(counts.get(state), 1, `${state} is assigned to one state area`);
  }
  const cities = new Set(Object.values(us.city_aliases));
  cities.delete("Remote");
  cities.delete("Hybrid");
  for (const city of cities) {
    if (city === "New York") continue; // the state name and city canonical share one term
    assert.equal(counts.get(city), 1, `${city} is assigned to one state area`);
  }
  assert.equal(counts.get("New York"), 1);
  for (const place of assigned) {
    assert.ok(
      us.region_names.includes(place) || cities.has(place),
      `${place} is a configured state or city`,
    );
  }
  for (const code of stateKeys) {
    assert.match(code, /^[a-z]{2}$/, `${code} is a postal-code state key`);
  }
  assert.ok(us.location_ambiguous.includes("Portland"), "ambiguous cities are declared");
  assert.ok(us.location_ambiguous.includes("Kansas City"), "Kansas City is declared ambiguous");
  for (const place of us.location_ambiguous) {
    assert.ok(counts.has(place), `${place} is a mapped state or city`);
  }
  assert.deepEqual(Object.keys(template("market.il.yaml")).includes("location_ambiguous"), false);
});


test("an older market.yaml inherits the new provider and aggregation keys from the manifest", () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-old-market-keys-"));
  try {
    writeFileSync(
      join(dir, "market.yaml"),
      [
        "country: US",
        "currency: USD",
        "comp_period: year",
        "country_names: [United States]",
        "currency_markers: { USD: [\"$\"] }",
        "sources: {}",
        "clearance_patterns: []",
        "exclude_title_patterns: []",
        "city_aliases: {}",
        "remote_deny_regions: []",
      ].join("\n"),
      "utf8",
    );
    setConfigDir(dir);
    const market = loadMarket();
    assert.equal(market.company_list, "us_wikipedia");
    assert.ok((market.company_list_categories ?? []).includes("Category:Software companies of the United States"));
    assert.equal(market.seed_search_text, "United States");
    assert.equal(market.aggregation?.sweep, "usaspending");
    assert.equal(market.aggregation?.backfill_sweep, "us_registries");
    assert.equal(market.market_label, "United States");
    assert.equal(market.launch_state, "debug");

    writeFileSync(
      join(dir, "market.yaml"),
      readFileSync(join(dir, "market.yaml"), "utf8").replace(
        "sources: {}",
        "company_list_categories: not-a-list\nsources: {}",
      ),
      "utf8",
    );
    assert.throws(() => loadMarket(), /company_list_categories must be a list/);
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});
