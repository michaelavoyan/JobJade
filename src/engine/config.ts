import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import type { Comp } from "./types.ts";
import { configDir, templatesDir, warn } from "./util.ts";
import { MARKET_MANIFEST } from "../shared/market-manifest.ts";
import { DEFAULT_FIELD, FIELDS } from "./fields.ts";
import type { Field } from "./fields.ts";
import { SEGMENT_IDS, normalizeSegmentIds } from "../shared/segments.ts";
import { normalizeInterests } from "../shared/profile.ts";
import type { TracksDebugInfo } from "../shared/api.ts";

export { FIELDS, DEFAULT_FIELD, fieldById } from "./fields.ts";
export type { Field } from "./fields.ts";

export interface Track {
  key: string;
  label: string;
  enabled: boolean;
  weight: number;
  order: number;
  brief: string;
  title_include: string[];
  title_exclude: string[];
  /** A level token set the plan may provide: manager, lead, head, director... */
  level_tokens?: string[];
  /** Domain tokens: mobile, platform, frontend, r&d... */
  domain_tokens?: string[];
  /** Function tokens: engineering, technology, software... They keep a
   *  level-only track from accepting a senior title in another function. */
  function_tokens?: string[];
  /** The field this track belongs to. Absent means "it", for older configs. */
  field?: string;
}

export interface ProfileLocations {
  allowed: string[];
  regions: string[];
  commute_max_minutes?: number;
  remote_ok: boolean;
  hybrid_ok: boolean;
  onsite_only_ok: boolean;
  /** Include remote roles outside selected areas within the same country (default off; legacy key name). */
  remote_abroad_ok: boolean;
}

export interface Profile {
  name: string;
  email?: string;
  phone?: string;
  country: string;
  /** Filename of the CV this profile came from, shown in the UI. */
  cv_file?: string;
  /** The primary kind of work being searched for. */
  field?: string;
  /** Adjacent fields, searched with the primary one. */
  also_fields?: string[];
  experience: {
    total_years: number;
    management_years: number;
    max_team_size?: number;
    employment_status?: string;
  };
  headline?: string;
  current_title?: string;
  previous_titles?: string[];
  domains: string[];
  /** Fields the candidate wants to move into, beyond what the CV proves. */
  interests: string[];
  stack: string[];
  ai_practice: string[];
  people_management: string[];
  languages?: Record<string, string>;
  education?: { degree?: string; institution?: string };
  military?: { unit?: string; rank?: string };
  citizenship?: string[];
  comp_floor: Comp | null;
  locations: ProfileLocations;
  authorization_must_pass: boolean;
}

export interface Market {
  country: string;
  /** Display label from template metadata; falls back in the shared options contract. */
  market_label?: string;
  /** Public or owner-debug launch gate from template metadata. */
  launch_state?: "public" | "debug";
  currency: string;
  comp_period: string;
  sources: Record<string, { enabled: boolean; note?: string }>;
  clearance_patterns: string[];
  exclude_title_patterns: string[];
  city_aliases: Record<string, string>;
  /** Currency code -> the strings that represent it in postings. */
  currency_markers: Record<string, string[]>;
  /** Country code for the Adzuna feed, when this market has one. */
  adzuna_country?: string;
  /** Public company-list provider key from the explicit provider registry. */
  company_list?: string;
  /** Wikipedia categories for category-based discovery providers. */
  company_list_categories?: string[];
  /** Locality text used when checking whether a seed board serves this market. */
  seed_search_text?: string;
  /** Aggregation sweep registry keys for this market. */
  aggregation?: {
    backfill?: string;
    sweep?: string;
    backfill_sweep?: string;
  };
  /** How this country is written in postings. */
  country_names: string[];
  /** Full region/state names accepted as being in this market. */
  region_names?: string[];
  /** Deprecated compatibility field; search-based discovery was removed. */
  discovery_cities?: string[];
  /** Regions that mean "remote, but not for candidates in this market".
   *  A remote posting whose location names one of these is dropped. */
  remote_deny_regions: string[];
  /** Optional broad areas (e.g. Israel Center/North/South/Jerusalem or US
   *  states): area key -> canonical place names from city_aliases/region_names. */
  location_regions?: Record<string, string[]>;
  /** Optional display/sub-category grouping of area keys (e.g. US Census
   *  region -> state keys). Group keys are picker controls, not saved areas. */
  location_groups?: Record<string, string[]>;
  /** Display labels for group and area keys (English source strings; the UI
   *  translates them through the active locale dictionaries). */
  location_labels?: Record<string, string>;
  /** Optional short place codes mapped to area keys (e.g. US states:
   *  MI -> mi). Matched only as whole location segments, never substrings;
   *  codes that are also ISO country codes need a city/area match first. */
  location_codes?: Record<string, string>;
  /** City names that exist in more than one area (e.g. Portland, Aurora). A
   *  bare ambiguous city is treated as unknown and always kept; a state name
   *  in the same location resolves it. */
  location_ambiguous?: string[];
  /** Employer segments offered to the CV planner and company classifier.
   *  Absent means the full shared taxonomy. */
  segments?: string[];
}

export interface Company {
  name: string;
  source: string;
  /** Stored board ident; lets collection report per-board outcomes. */
  ident?: string;
  slug?: string;
  uid?: string;
  token?: string;
}

function readYaml<T>(name: string): T {
  const dir = configDir();
  const path = resolve(dir, name);
  if (!existsSync(path)) {
    throw new Error(
      `missing ${name} in ${dir}.\n` +
        "Nothing user-specific is stored in the repository. Create your config first:\n" +
        "  npm run init\n" +
        "then edit the files it creates, or point at an existing directory with --config <dir>.",
    );
  }
  const value = parse(readFileSync(path, "utf8")) as T;
  if (value === null || value === undefined) {
    throw new Error(`${path} is empty`);
  }
  return value;
}

/** What a profile file may contain: everything in Profile, with a partial
 *  locations block, because a hand-written file often omits fields. */
export type ProfileFile = Omit<Profile, "locations"> & {
  locations?: Partial<ProfileLocations>;
};

function normaliseLocations(raw: Partial<ProfileLocations> | undefined): ProfileLocations {
  return {
    allowed: Array.isArray(raw?.allowed) ? raw.allowed : [],
    regions: Array.isArray(raw?.regions) ? raw.regions : [],
    commute_max_minutes: raw?.commute_max_minutes,
    remote_ok: typeof raw?.remote_ok === "boolean" ? raw.remote_ok : true,
    hybrid_ok: typeof raw?.hybrid_ok === "boolean" ? raw.hybrid_ok : true,
    onsite_only_ok: typeof raw?.onsite_only_ok === "boolean" ? raw.onsite_only_ok : false,
    remote_abroad_ok:
      typeof raw?.remote_abroad_ok === "boolean" ? raw.remote_abroad_ok : false,
  };
}

/**
 * config/profile.yaml is generated from your CV (`npm run profile`) or copied
 * from templates/. It is input, never a hardcoded default.
 */
export function loadProfile(): Profile {
  const file = readYaml<ProfileFile>("profile.yaml");
  const p: Profile = { ...file, locations: normaliseLocations(file.locations) };

  if (!p.name || p.name === "Your Name") {
    throw new Error(
      `${configDir()}/profile.yaml has no name. Run: npm run profile -- <cv.pdf> ` +
        "or edit the file by hand.",
    );
  }
  if (!p.experience) throw new Error(`${configDir()}/profile.yaml: experience block is required`);

  p.comp_floor = p.comp_floor ?? null;
  p.authorization_must_pass = p.authorization_must_pass ?? true;
  p.domains = p.domains ?? [];
  p.interests = normalizeInterests(p.interests);
  p.field = p.field ?? "it";
  p.also_fields = Array.isArray(p.also_fields) ? p.also_fields : [];
  p.stack = p.stack ?? [];
  p.ai_practice = p.ai_practice ?? [];
  p.people_management = p.people_management ?? [];

  if (!p.experience.total_years) {
    throw new Error(
      `${configDir()}/profile.yaml: experience.total_years must be greater than 0`,
    );
  }
  if (!p.stack.length) warn("profile: stack is empty — scoring quality will suffer");
  if (!p.domains.length) warn("profile: domains is empty — scoring quality will suffer");
  return p;
}

/** Read-only tracks diagnostics for the state payload. */
export function loadTracksDebug(): TracksDebugInfo | null {
  try {
    const doc = readYaml<{
      version?: number;
      tracks?: Record<string, { title_include?: string[]; enabled?: boolean }>;
    }>("tracks.yaml");
    return {
      version: Number(doc.version ?? 1),
      tracks: Object.entries(doc.tracks ?? {}).map(([key, track]) => ({
        key,
        includes: (track.title_include ?? []).length,
        enabled: track.enabled !== false,
      })),
    };
  } catch {
    return null;
  }
}

export function loadTracks(): Track[] {
  let raw: { tracks?: Record<string, Omit<Track, "key">> };
  try {
    raw = readYaml<{ tracks: Record<string, Omit<Track, "key">> }>("tracks.yaml");
  } catch {
    // The catalog is gone; a profile without a plan simply has no tracks yet.
    return [];
  }
  if (!raw.tracks) throw new Error("config/tracks.yaml: tracks block is required");
  return Object.entries(raw.tracks).map(([key, t]) => {
    const rawField = typeof t.field === "string" ? t.field.trim() : "";
    const field = rawField ? rawField.toLowerCase() : DEFAULT_FIELD;
    return {
      key,
      label: t.label ?? key,
      enabled: t.enabled ?? true,
      weight: t.weight ?? 1,
      order: t.order ?? 99,
      brief: t.brief ?? "",
      title_include: t.title_include ?? [],
      title_exclude: t.title_exclude ?? [],
      level_tokens: t.level_tokens ?? [],
      domain_tokens: t.domain_tokens ?? [],
      function_tokens: t.function_tokens ?? [],
      field,
    };
  });
}

/** The tracks a profile's field searches. A typo in `field` is caught by loadTracks. */
export function tracksForField(tracks: Track[], field: string | undefined): Track[] {
  const id = field ?? DEFAULT_FIELD;
  return tracks.filter((track) => (track.field ?? DEFAULT_FIELD) === id);
}

/**
 * The write-path guard for a field selection. Returns the message to show, or
 * null. Adjacency is capped at two: a third field is not "adjacent", it is a
 * different search.
 */
export function invalidFieldSelection(field: string, also: string[]): string | null {
  const known = new Set(FIELDS.map((entry) => entry.id));
  if (!known.has(field)) return `unsupported field "${field}"`;
  if (also.length > 2) return "choose at most two adjacent fields";
  for (const id of also) {
    if (!known.has(id)) return `unsupported field "${id}"`;
    if (id === field) return "the primary field cannot also be adjacent";
  }
  if (new Set(also).size !== also.length) return "duplicate adjacent field";
  return null;
}

/** Primary field plus adjacent ones, known and de-duplicated. */
export function fieldsForProfile(profile: {
  field?: string;
  also_fields?: string[];
}): string[] {
  // The plan may detect a field that is not in the starter preset catalog.
  // Never collapse a real profile field back to the default; FIELDS is a
  // preset/fallback list, not a gate.
  const primary =
    typeof profile.field === "string" && profile.field.trim()
      ? profile.field.trim()
      : DEFAULT_FIELD;
  const also = (profile.also_fields ?? [])
    .map((id) => String(id).trim())
    .filter((id) => Boolean(id) && id !== primary);
  return [primary, ...new Set(also)];
}

/** The fields a directory can offer: those with at least one enabled track. */
export function fieldsWithTracks(tracks: Track[]): Field[] {
  const fields: Field[] = [];
  const seen = new Set<string>();
  for (const track of tracks) {
    if (!track.enabled) continue;
    const id = track.field ?? DEFAULT_FIELD;
    if (seen.has(id)) continue;
    seen.add(id);
    fields.push(
      FIELDS.find((entry) => entry.id === id) ?? {
        id,
        label: id.replace(/_/g, " "),
        excludeTitles: [],
        context: "",
      },
    );
  }
  return fields;
}

/**
 * Enabled tracks for the field. Throws when a declared field has none: scoring
 * nothing silently is worse than failing the run with the reason.
 */
export function enabledTracksForField(
  tracks: Track[],
  field: string | undefined,
): Track[] {
  return enabledTracksForFields(tracks, [field ?? DEFAULT_FIELD]);
}

/**
 * Enabled tracks for a primary field and its adjacents. A field without tracks
 * contributes nothing; if that leaves no track at all the run fails with the
 * primary field named.
 */
export function enabledTracksForFields(
  tracks: Track[],
  fields: string[],
): Track[] {
  const selected = tracks.filter(
    (track) => track.enabled && fields.includes(track.field ?? DEFAULT_FIELD),
  );
  if (!selected.length) {
    throw new Error(
      `config/tracks.yaml: no enabled track for field "${fields[0] ?? DEFAULT_FIELD}"`,
    );
  }
  return selected;
}

export function loadMarket(): Market {
  const m = readYaml<Market>("market.yaml");
  if (!m.country) throw new Error("config/market.yaml: country is required");
  if (!m.currency) throw new Error("config/market.yaml: currency is required");
  if (!m.comp_period) throw new Error("config/market.yaml: comp_period is required");
  m.sources = m.sources ?? {};
  m.clearance_patterns = m.clearance_patterns ?? [];
  m.exclude_title_patterns = m.exclude_title_patterns ?? [];
  m.city_aliases = m.city_aliases ?? {};
  m.currency_markers = m.currency_markers ?? {};
  m.remote_deny_regions = m.remote_deny_regions ?? [];
  m.country_names = m.country_names ?? [];
  m.region_names = m.region_names ?? [];
  if (m.company_list !== undefined && typeof m.company_list !== "string") {
    throw new Error("config/market.yaml: company_list must be a provider name");
  }
  if (
    m.company_list_categories !== undefined &&
    (!Array.isArray(m.company_list_categories) ||
      m.company_list_categories.some((entry) => typeof entry !== "string"))
  ) {
    throw new Error("config/market.yaml: company_list_categories must be a list of strings");
  }
  if (
    m.aggregation !== undefined &&
    (!m.aggregation || typeof m.aggregation !== "object" || Array.isArray(m.aggregation))
  ) {
    throw new Error("config/market.yaml: aggregation must be a mapping");
  }
  const manifestEntry = MARKET_MANIFEST.find(
    (entry) => entry.code.toUpperCase() === String(m.country).trim().toUpperCase(),
  );
  if (m.company_list === undefined && manifestEntry?.companyList) {
    m.company_list = manifestEntry.companyList;
  }
  if (m.seed_search_text !== undefined && typeof m.seed_search_text !== "string") {
    throw new Error("config/market.yaml: seed_search_text must be a string");
  }
  if (m.adzuna_country !== undefined && typeof m.adzuna_country !== "string") {
    throw new Error("config/market.yaml: adzuna_country must be a string");
  }
  if (m.market_label !== undefined && typeof m.market_label !== "string") {
    throw new Error("config/market.yaml: market_label must be a string");
  }
  if (
    m.launch_state !== undefined &&
    m.launch_state !== "public" &&
    m.launch_state !== "debug"
  ) {
    throw new Error('config/market.yaml: launch_state must be "public" or "debug"');
  }
  if (m.market_label === undefined && manifestEntry?.label) {
    m.market_label = manifestEntry.label;
  }
  if (m.launch_state === undefined && manifestEntry?.launch) {
    m.launch_state = manifestEntry.launch;
  }
  if (m.company_list_categories === undefined && manifestEntry?.companyListCategories?.length) {
    m.company_list_categories = [...manifestEntry.companyListCategories];
  }
  if (m.seed_search_text === undefined && manifestEntry?.seedSearchText) {
    m.seed_search_text = manifestEntry.seedSearchText;
  }
  if (m.aggregation === undefined && manifestEntry?.aggregation) {
    const entry = manifestEntry.aggregation;
    m.aggregation = {
      ...(entry.backfill ? { backfill: entry.backfill } : {}),
      ...(entry.sweep ? { sweep: entry.sweep } : {}),
      ...(entry.backfillSweep ? { backfill_sweep: entry.backfillSweep } : {}),
    };
  }
  if (m.adzuna_country === undefined && manifestEntry?.adzunaCountry) {
    m.adzuna_country = manifestEntry.adzunaCountry;
  }
  const hasRegions = Boolean(
    m.location_regions && Object.keys(m.location_regions).length > 0,
  );
  const configRegionKeys = Object.keys(m.location_regions ?? {});
  let legacyGroupShape = false;
  if (
    !hasRegions ||
    m.location_groups === undefined ||
    m.location_labels === undefined ||
    m.location_codes === undefined ||
    m.location_ambiguous === undefined
  ) {
    try {
      const templatePath = resolve(
        templatesDir(),
        `market.${String(m.country).toLowerCase()}.yaml`,
      );
      if (existsSync(templatePath)) {
        const template = parse(readFileSync(templatePath, "utf8")) as Partial<Market>;
        // Older US configs saved the four Census groupings as location_regions.
        // When the template now groups state keys, replace that legacy shape.
        const templateGroupKeys = new Set(Object.keys(template.location_groups ?? {}));
        legacyGroupShape =
          m.location_groups === undefined &&
          configRegionKeys.length > 0 &&
          configRegionKeys.every((key) => templateGroupKeys.has(key));
        if ((!hasRegions || legacyGroupShape) && template.location_regions) {
          m.location_regions = template.location_regions;
        }
        if (m.location_groups === undefined && template.location_groups) {
          m.location_groups = template.location_groups;
        }
        if (m.location_labels === undefined && template.location_labels) {
          m.location_labels = template.location_labels;
        }
        if (m.location_codes === undefined && template.location_codes) {
          m.location_codes = template.location_codes;
        }
        if (m.location_ambiguous === undefined && template.location_ambiguous) {
          m.location_ambiguous = template.location_ambiguous;
        }
      }
    } catch {
      // No template default available: run without area filtering.
    }
  }
  m.location_regions = Object.fromEntries(
    Object.entries(m.location_regions ?? {}).map(([key, cities]) => [
      key,
      Array.isArray(cities) ? cities.map(String) : [],
    ]),
  );
  const regionKeys = new Set(Object.keys(m.location_regions));
  m.location_groups = Object.fromEntries(
    Object.entries(m.location_groups ?? {})
      .map(([group, keys]) => [
        group,
        (Array.isArray(keys) ? keys.map(String) : []).filter((key) => regionKeys.has(key)),
      ])
      .filter(([, keys]) => keys.length > 0),
  );
  m.location_labels = Object.fromEntries(
    Object.entries(m.location_labels ?? {})
      .filter(([key, label]) => Boolean(key) && typeof label === "string" && label.trim())
      .map(([key, label]) => [key, label]),
  );
  m.location_codes = Object.fromEntries(
    Object.entries(m.location_codes ?? {})
      .map(([code, area]) => [String(code).trim().toUpperCase(), String(area).trim().toLowerCase()])
      .filter(([code, area]) => /^[A-Z0-9-]{2,10}$/.test(code) && regionKeys.has(area)),
  );
  m.location_ambiguous = Array.isArray(m.location_ambiguous)
    ? m.location_ambiguous.map(String)
    : [];
  const configuredSegments = normalizeSegmentIds(m.segments, SEGMENT_IDS.length);
  m.segments = configuredSegments.length ? configuredSegments : [...SEGMENT_IDS];
  if (!Array.isArray(m.discovery_cities)) m.discovery_cities = undefined;
  return m;
}

/**
 * Header that lets the edge Worker route Sentry errors for proxied requests to
 * the region of the active market. Returns no header when config is unreadable.
 */
export function marketHeader(): Record<string, string> {
  try {
    const country = loadMarket().country.trim().toLowerCase();
    return /^[a-z]{2}$/.test(country) ? { "x-jobjade-market": country } : {};
  } catch {
    return {};
  }
}

/** Optional: the tenant directory in the database is the primary source, and
 *  this file only holds manual pins. */

/** Changes whenever the profile or track briefs change, forcing a re-score. */
export function profileHash(profile: Profile, tracks: Track[]): string {
  const payload = JSON.stringify({
    experience: profile.experience,
    stack: profile.stack,
    domains: profile.domains,
    ai_practice: profile.ai_practice,
    people_management: profile.people_management,
    comp_floor: profile.comp_floor,
    locations: profile.locations,
    field: profile.field ?? DEFAULT_FIELD,
    also_fields: [...(profile.also_fields ?? [])].sort(),
    tracks: tracks.map((t) => ({
      key: t.key,
      brief: t.brief,
      weight: t.weight,
      // Filtering depends on these; leaving them out meant a keyword edit never
      // re-examined postings that had already been rejected or scored.
      title_include: t.title_include,
      title_exclude: t.title_exclude,
    })),
  });
  return createHash("sha1").update(payload).digest("hex").slice(0, 16);
}
