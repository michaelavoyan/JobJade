import { loadMarket, type Market } from "../config.ts";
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
    return (job) => jobAllowedInMarket(job, market);
  } catch {
    return undefined;
  }
}
