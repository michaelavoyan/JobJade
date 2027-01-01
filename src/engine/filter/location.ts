import { loadMarket, loadProfile, type Market, type Profile } from "../config.ts";
import type { Job } from "../types.ts";
import { wholeWordIncludes, wholeWordSpans } from "../location-match.ts";

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

const regionDisplay = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();

/** True when a short code is also an ISO country/region code (DE, CA, IL...). */
function countryCodeCollision(code: string): boolean {
  if (!/^[A-Z]{2}$/.test(code) || !regionDisplay) return false;
  try {
    const name = regionDisplay.of(code);
    return Boolean(name && name !== code && name !== "Unknown Region");
  } catch {
    return false;
  }
}

/** Complete location segments split on commas/semicolons/pipes. */
function locationSegments(place: string): string[] {
  return norm(place)
    .split(/[,;|]/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

/** Whole-segment code matches for one normalised location string. */
function placeCodeAreas(place: string, market: Market): string[] {
  const codes = market.location_codes ?? {};
  if (!Object.keys(codes).length) return [];
  const areas: string[] = [];
  for (const segment of locationSegments(place)) {
    const code = segment.toUpperCase();
    const area = codes[code];
    if (!area) continue;
    // A bare country-code-like segment (Berlin, DE) is too ambiguous to
    // place the posting in this market on its own; a recognized city or state
    // term already handles those cases.
    if (countryCodeCollision(code)) continue;
    areas.push(area);
  }
  return areas;
}

function countryCodeMention(text: string, code: string): boolean {
  if (!code) return false;
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[,\\s(])${escaped}($|[,\\s)])`, "gi");
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const before = text.slice(0, start);
    // A comma-separated suffix like "Chicago, IL" is usually a subdivision
    // code, not proof of the market country (IL is also a US state code).
    // Accept a remote/global-scoped mention such as "Remote, IL" instead.
    if (/,\s*$/.test(before) && !/\b(?:remote|anywhere|global|nationwide|work from home)\b/.test(before)) {
      continue;
    }
    return true;
  }
  return false;
}

/** True when a posting names a city or country of the selected market. */
export function locationsInMarket(locations: string[], market: Market): boolean {
  const places = locations.map(norm).filter(Boolean);
  if (!places.length) return false;

  const names = [
    ...(market.country_names ?? []),
    ...(market.region_names ?? []),
  ].map(norm).filter(Boolean);
  const cities = new Set<string>();
  for (const [alias, canonical] of Object.entries(market.city_aliases ?? {})) {
    // Remote/Hybrid are work modes, not evidence of a country.
    const canonicalPlace = norm(String(canonical ?? ""));
    if (canonicalPlace === "remote" || canonicalPlace === "hybrid") continue;
    if (alias) cities.add(norm(alias));
    if (canonicalPlace) cities.add(canonicalPlace);
  }
  const code = norm(market.country ?? "");

  return places.some(
    (place) =>
      names.some((name) => wholeWordIncludes(place, name)) ||
      [...cities].some((city) => wholeWordIncludes(place, city)) ||
      countryCodeMention(place, code) ||
      placeCodeAreas(place, market).length > 0,
  );
}

interface RegionTerm {
  regions: Set<string>;
  isState: boolean;
  isAmbiguous: boolean;
}

interface RegionMatcher {
  terms: Map<string, RegionTerm>;
}

const matcherCache = new WeakMap<Market, RegionMatcher>();

/**
 * Compile the configured area map into whole-word terms. City aliases resolve
 * to their canonical city's area (e.g. "nyc" -> New York), state names are
 * marked authoritative, and names shared by several areas are marked
 * ambiguous so a bare ambiguous city stays unknown.
 */
function compileRegionMatcher(market: Market): RegionMatcher {
  const cached = matcherCache.get(market);
  if (cached) return cached;
  const terms = new Map<string, RegionTerm>();
  const states = new Set((market.region_names ?? []).map(norm).filter(Boolean));
  const ambiguous = new Set((market.location_ambiguous ?? []).map(norm).filter(Boolean));

  const add = (
    rawTerm: string,
    regions: Iterable<string>,
    inheritedAmbiguous = false,
  ): void => {
    const term = norm(rawTerm);
    if (!term) return;
    let entry = terms.get(term);
    if (!entry) {
      entry = {
        regions: new Set(),
        isState: states.has(term),
        isAmbiguous: ambiguous.has(term) || inheritedAmbiguous,
      };
      terms.set(term, entry);
    }
    for (const region of regions) entry.regions.add(region);
    if (states.has(term)) entry.isState = true;
    if (ambiguous.has(term) || inheritedAmbiguous) entry.isAmbiguous = true;
  };

  for (const [region, places] of Object.entries(market.location_regions ?? {})) {
    for (const place of places) add(place, [region]);
  }
  for (const [alias, canonical] of Object.entries(market.city_aliases ?? {})) {
    const canonicalTerm = terms.get(norm(canonical));
    if (!canonicalTerm) continue;
    add(alias, [...canonicalTerm.regions], canonicalTerm.isAmbiguous);
  }

  const matcher = { terms };
  matcherCache.set(market, matcher);
  return matcher;
}

/** Whole-word term matches for one normalised location string. */
function placeMatches(place: string, matcher: RegionMatcher): RegionTerm[] {
  const found: { start: number; end: number; entry: RegionTerm }[] = [];
  for (const [term, entry] of matcher.terms) {
    for (const span of wholeWordSpans(place, term)) {
      found.push({ start: span.start, end: span.end, entry });
    }
  }
  if (!found.length) return [];

  // A longer phrase wins over a shorter one inside it: "Washington, DC"
  // beats the state "Washington"; "Kansas City" beats "Kansas".
  const kept = found.filter(
    (match) =>
      !found.some(
        (other) =>
          other.end - other.start > match.end - match.start &&
          other.start <= match.start &&
          other.end >= match.end,
      ),
  );
  // An explicit state resolves ambiguous cities: "Portland, Maine" is
  // Northeast, not West. Otherwise a bare ambiguous city is ignored so the
  // posting counts as unknown and is kept.
  if (kept.some((match) => match.entry.isState)) {
    return kept.filter((match) => match.entry.isState).map((match) => match.entry);
  }
  return kept.filter((match) => !match.entry.isAmbiguous).map((match) => match.entry);
}

/** Configured region keys for a market, in config order. */
export function marketRegionKeys(market: Market): string[] {
  return Object.keys(market.location_regions ?? {});
}

/**
 * Normalise area selections against the current market config. Unknown keys
 * are dropped; a legacy group key (e.g. `northeast`) expands to its configured
 * child state keys so older saved selections keep working. Saved selections
 * always contain area keys, never group keys.
 */
export function selectedRegionKeys(rawValues: readonly unknown[], market: Market): string[] {
  const allowed = new Set(marketRegionKeys(market));
  const groups = market.location_groups ?? {};
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown): void => {
    const key = String(raw);
    if (!allowed.has(key) || seen.has(key)) return;
    seen.add(key);
    result.push(key);
  };
  for (const raw of rawValues) {
    const key = String(raw);
    if (allowed.has(key)) {
      add(key);
      continue;
    }
    for (const child of groups[key] ?? []) add(child);
  }
  return result;
}

/** Selected area keys that exist in the current market config. */
export function selectedRegions(
  profile: Pick<Profile, "locations"> | null | undefined,
  market: Market,
): string[] {
  return selectedRegionKeys(profile?.locations?.regions ?? [], market);
}

export interface LocationFilterOptions {
  /** Include remote roles outside selected areas within the same country. */
  includeRemoteOutsideAreas?: boolean;
}

/**
 * True when a posting passes the optional region filter. Postings with no
 * recognised location ("unknown", including a bare ambiguous city) always
 * pass, as do remote postings in a selected area. Remote postings tied to a
 * known area outside the selection pass only when the same-country remote-area
 * preference is enabled.
 */
export function jobMatchesRegions(
  job: Pick<Job, "remote" | "locations">,
  regions: string[],
  market: Market,
  options: LocationFilterOptions = {},
): boolean {
  if (!regions.length) return true;
  if (job.remote && options.includeRemoteOutsideAreas) return true;
  const places = job.locations.map(norm).filter(Boolean);
  if (!places.length) return true;
  const matcher = compileRegionMatcher(market);
  const selected = new Set(regions);
  let known = false;
  for (const place of places) {
    for (const entry of placeMatches(place, matcher)) {
      known = true;
      for (const region of entry.regions) {
        if (selected.has(region)) return true;
      }
    }
    for (const area of placeCodeAreas(place, market)) {
      known = true;
      if (selected.has(area)) return true;
    }
  }
  return !known;
}

function remoteRegionDenied(locations: string[], market: Market): boolean {
  const text = locations.map(norm).join(" ");
  if (!text) return false;
  // Worldwide / anywhere overrides a regional restriction.
  if (/\b(?:worldwide|anywhere|global)\b/.test(text)) return false;
  return (market.remote_deny_regions ?? []).some(
    (region) => Boolean(region) && wholeWordIncludes(text, norm(region)),
  );
}

/**
 * A posting is shown or scored only when it is in the selected country.
 * Remote work never bypasses the country boundary: generic/global remote
 * locations have no positive country evidence and are excluded. Some adapters
 * hold boards with roles in other countries; `job.country` is the market's
 * country for built jobs, so the locations decide. An explicit foreign country
 * on an imported/external job still excludes it.
 */

export function jobAllowedInMarket(job: Job, market: Market): boolean {
  if (
    job.country &&
    market.country &&
    job.country.toUpperCase() !== market.country.toUpperCase()
  ) {
    return false;
  }
  if (!locationsInMarket(job.locations, market)) return false;
  if (job.remote && remoteRegionDenied(job.locations, market)) return false;
  return true;
}

export interface MarketLocationPolicy {
  allowedInMarket(job: Job): boolean;
  matchesRegions(job: Pick<Job, "remote" | "locations">): boolean;
  eligible(job: Job): boolean;
}

/** One composition of country eligibility, selected areas and the area option. */
export function marketLocationPolicy(
  market: Market,
  profile?: Pick<Profile, "locations"> | null,
): MarketLocationPolicy {
  const regions = selectedRegions(profile ?? null, market);
  const options = {
    includeRemoteOutsideAreas: Boolean(profile?.locations?.remote_abroad_ok),
  };
  const allowedInMarket = (job: Job) => jobAllowedInMarket(job, market);
  const matchesRegions = (job: Pick<Job, "remote" | "locations">) =>
    jobMatchesRegions(job, regions, market, options);
  return {
    allowedInMarket,
    matchesRegions,
    eligible: (job) => allowedInMarket(job) && matchesRegions(job),
  };
}

/** The current market's fail-closed eligibility predicate. */
export function marketEligibility(): (job: Job) => boolean {
  try {
    const market = loadMarket();
    let profile: Profile | undefined;
    try {
      profile = loadProfile();
    } catch {
      profile = undefined;
    }
    return marketLocationPolicy(market, profile).eligible;
  } catch {
    return () => false;
  }
}
