import type { Market, Profile, Track } from "../config.ts";
import type { RunPlan } from "../plan.ts";
import type { Comp, Job, Period } from "../types.ts";
import { jobAllowedInMarket, jobMatchesRegions, selectedRegions } from "./location.ts";
import { wholeWordIncludes } from "../location-match.ts";

export interface PrefilterContext {
  plan: RunPlan | null;
  profile: Profile;
  market: Market;
  tracks: Track[];
}

export interface PrefilterResult {
  keep: Job[];
  rejected: { job: Job; reason: string }[];
}

/** A deterministic reason a posting never reaches the model. */
export type RejectReason =
  | "other-country"
  | "outside-region"
  | "excluded-title"
  | "authorization"
  | "duplicate"
  | "below-pay-floor";

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

function matchesAny(text: string, patterns: string[]): boolean {
  const haystack = norm(text);
  return patterns.some((pattern) => {
    if (!pattern) return false;
    // The market patterns are regexes; a bad one must not stop a run.
    try {
      return new RegExp(pattern, "i").test(haystack);
    } catch {
      return haystack.includes(norm(pattern));
    }
  });
}

function monthlyAmount(comp: Comp | null | undefined, defaultPeriod?: Period): number | null {
  if (!comp?.amount) return null;
  const period = comp.period ?? defaultPeriod;
  if (!period) return null;
  if (period === "month") return comp.amount;
  if (period === "year") return Math.round(comp.amount / 12);
  if (period === "day") return Math.round(comp.amount * 21);
  if (period === "hour") return Math.round(comp.amount * 160);
  return null;
}

/**
 * Drops only what is impossible, not what is merely unlikely.
 *
 * A posting is removed before the model when the market cannot employ the
 * candidate there, when the plan excludes its title, when it requires a
 * clearance or citizenship the candidate must pass on, when it repeats another
 * posting, or when it pays below a known floor. Everything else — including a
 * title that only partly matches — still gets a model verdict, because the
 * model is the judge of fit and the filter is not.
 */
export function prefilterJobs(jobs: Job[], context: PrefilterContext): PrefilterResult {
  const { plan, profile, market, tracks } = context;
  const regions = selectedRegions(profile, market);
  const locationOptions = {
    includeRemoteOutsideAreas: Boolean(profile.locations?.remote_abroad_ok),
  };
  const excludedTitles = [
    ...(plan?.field.excludeTitles ?? []),
    ...market.exclude_title_patterns,
  ];
  const clearancePatterns = profile.authorization_must_pass
    ? (market.clearance_patterns ?? [])
    : [];
  const floor = profile.comp_floor?.amount && profile.comp_floor.amount > 0
    ? monthlyAmount(profile.comp_floor, market.comp_period as Period)
    : null;

  const keep: Job[] = [];
  const rejected: { job: Job; reason: RejectReason }[] = [];
  const seen = new Set<string>();

  for (const job of jobs) {
    // Only postings with positive evidence of the selected country pass;
    // remote never bypasses the country boundary.
    if (!jobAllowedInMarket(job, market)) {
      rejected.push({ job, reason: "other-country" });
      continue;
    }

    // Selected area filter runs before any model call; unknown locations are
    // always kept, while same-country remote roles outside the selected areas
    // depend on the remote-area preference.
    if (!jobMatchesRegions(job, regions, market, locationOptions)) {
      rejected.push({ job, reason: "outside-region" });
      continue;
    }

    if (excludedTitles.length && matchesAny(job.title, excludedTitles)) {
      rejected.push({ job, reason: "excluded-title" });
      continue;
    }

    if (
      clearancePatterns.length &&
      matchesAny(`${job.title}\n${job.description}`, clearancePatterns)
    ) {
      rejected.push({ job, reason: "authorization" });
      continue;
    }

    const amount = monthlyAmount(job.comp, market.comp_period as Period);
    if (floor && amount !== null && amount < floor) {
      rejected.push({ job, reason: "below-pay-floor" });
      continue;
    }

    // The same opening is often listed on two boards; the model should judge
    // it once. The first listing wins, and its own board keeps the credit.
    const key = `${norm(job.company)}|${norm(job.title)}`;
    if (seen.has(key)) {
      rejected.push({ job, reason: "duplicate" });
      continue;
    }
    seen.add(key);
    keep.push(job);
  }

  // The scorer works best-first: a title that names a track, then the market's
  // own cities, then freshness. Ordering is the only place this signal is used;
  // it never removes a posting.
  const cities = Object.keys(market.city_aliases ?? {}).map((city) => norm(city));
  const now = Date.now();
  const signal = (job: Job): number => {
    let value = 0;
    const title = norm(job.title);
    for (const track of tracks) {
      for (const phrase of track.title_include) {
        if (title.includes(norm(phrase))) value += 3;
      }
    }
    if (cities.some((city) => job.locations.some((l) => wholeWordIncludes(norm(l), city)))) value += 2;
    if (job.remote) value += 1;
    const posted = job.postedAt ? Date.parse(job.postedAt) : Number.NaN;
    if (Number.isFinite(posted) && now - posted < 14 * 24 * 60 * 60 * 1000) value += 2;
    return value;
  };

  keep.sort((a, b) => signal(b) - signal(a));
  return { keep, rejected };
}
