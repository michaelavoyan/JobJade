import { loadMarket, loadProfile, type Market, type Profile } from "../config.ts";
import type { Job } from "../types.ts";

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

function countryCodeMention(text: string, code: string): boolean {
  if (!code) return false;
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[,\\s(])${escaped}($|[,\\s)])`, "i").test(text);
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
    if (alias) cities.add(norm(alias));
    if (canonical && canonical !== "Remote" && canonical !== "Hybrid") {
      cities.add(norm(canonical));
    }
  }
  const code = norm(market.country ?? "");

  return places.some(
    (place) =>
      names.some((name) => place.includes(name)) ||
      [...cities].some((city) => place.includes(city)) ||
      countryCodeMention(place, code),
  );
}

/**
 * A posting is shown or scored only when it is in the selected country, or
 * when it offers remote work. Some adapters hold boards with roles in other
 * countries; `job.country` is the market's country for built jobs, so the
 * locations decide. An explicit foreign country on an imported/external job
 * still excludes it.
 */
const WORD_CHAR = /[\p{L}\p{N}]/u;
const isWordChar = (char: string | undefined): boolean =>
  char !== undefined && WORD_CHAR.test(char);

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
    let from = 0;
    while (from <= place.length - term.length) {
      const index = place.indexOf(term, from);
      if (index === -1) break;
      if (
        !isWordChar(place[index - 1]) &&
        !isWordChar(place[index + term.length])
      ) {
        found.push({ start: index, end: index + term.length, entry });
      }
      from = index + 1;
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

/**
 * True when a posting passes the optional region filter. Remote postings and
 * postings with no recognised location ("unknown", including a bare ambiguous
 * city) always pass. A known posting must match at least one selected region.
 */
export function jobMatchesRegions(
  job: Pick<Job, "remote" | "locations">,
  regions: string[],
  market: Market,
): boolean {
  if (!regions.length) return true;
  if (job.remote) return true;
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
  }
  return !known;
}

function remoteRegionDenied(locations: string[], market: Market): boolean {
  const text = locations.map(norm).join(" ");
  if (!text) return false;
  // Worldwide / anywhere overrides a regional restriction.
  if (/\b(?:worldwide|anywhere|global)\b/.test(text)) return false;
  return (market.remote_deny_regions ?? []).some(
    (region) => Boolean(region) && text.includes(norm(region)),
  );
}

export function jobAllowedInMarket(job: Job, market: Market): boolean {
  if (job.remote) return !remoteRegionDenied(job.locations, market);
  if (
    job.country &&
    market.country &&
    job.country.toUpperCase() !== market.country.toUpperCase()
  ) {
    return false;
  }
  return locationsInMarket(job.locations, market);
}

/** The current market's eligibility predicate, or undefined if unreadable. */
export function marketEligibility(): ((job: Job) => boolean) | undefined {
  try {
    const market = loadMarket();
    let regions: string[] = [];
    try {
      regions = selectedRegions(loadProfile(), market);
    } catch {
      regions = [];
    }
    return (job) =>
      jobAllowedInMarket(job, market) && jobMatchesRegions(job, regions, market);
  } catch {
    return undefined;
  }
}
