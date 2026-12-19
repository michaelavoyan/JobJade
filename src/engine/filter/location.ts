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
/** Configured region keys for a market, in config order. */
export function marketRegionKeys(market: Market): string[] {
  return Object.keys(market.location_regions ?? {});
}

/** Selected region keys that exist in the current market config. */
export function selectedRegions(
  profile: Pick<Profile, "locations"> | null | undefined,
  market: Market,
): string[] {
  const allowed = new Set(marketRegionKeys(market));
  const raw = profile?.locations?.regions ?? [];
  return [...new Set(raw.map(String))].filter((key) => allowed.has(key));
}

/**
 * True when a posting passes the optional region filter. Remote postings and
 * postings with no recognised city ("unknown") always pass. A known posting
 * must match at least one selected region.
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
  const regionMap = market.location_regions ?? {};
  const selected = new Set(regions);
  let known = false;
  let matched = false;
  for (const [region, cities] of Object.entries(regionMap)) {
    const cityKeys = cities.map(norm).filter(Boolean);
    for (const place of places) {
      if (cityKeys.some((city) => place.includes(city))) {
        known = true;
        if (selected.has(region)) matched = true;
      }
    }
  }
  return !known || matched;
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
