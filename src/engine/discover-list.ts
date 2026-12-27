/**
 * Discovery from company names.
 *
 * This path takes a public list of companies, derives the slugs their ATS might
 * use, and probes the public APIs. No job board is scraped, and every hit is
 * verified against the company it claims to be.
 *
 * Measured yield on the original three platforms: roughly one live board per
 * fifteen names. The number is reported, not hidden.
 */
import { scheduler } from "./concurrency.ts";
import { normCompanyName as norm, slugCandidates } from "./company-name.ts";
import { DISCOVERY_PROBES } from "./ingest/discovery.ts";
import {
  discoveryGet,
  type DiscoveryHit,
} from "./ingest/discovery-probe.ts";

export type BoardHit = DiscoveryHit;

export interface ListDiscovery {
  names: number;
  probed: number;
  hits: BoardHit[];
  /** The names actually probed, so the caller can remember them. */
  checked: string[];
  errors: { name: string; message: string }[];
}

type Fetcher = typeof fetch;

/** Company names from a Wikipedia category, through the public API. */
async function categoryNames(category: string, fetchFn: Fetcher): Promise<string[]> {
  const url =
    "https://en.wikipedia.org/w/api.php?action=query&list=categorymembers" +
    `&cmtitle=${encodeURIComponent(category)}&cmlimit=500&format=json`;
  const res = await discoveryGet(fetchFn, url);
  if (!res) throw new Error(`${category}: could not reach the list`);
  // A silent zero here looked exactly like "this list is empty".
  if (!res.ok) throw new Error(`${category}: HTTP ${res.status}`);
  const data = (await res.json()) as { query?: { categorymembers?: { title?: string }[] } };
  return (data.query?.categorymembers ?? [])
    .map((m) => m.title ?? "")
    .filter((t) => t && !/^Category:/.test(t));
}

async function probe(
  name: string,
  fetchFn: Fetcher,
  domain?: string,
): Promise<BoardHit | null> {
  for (const slug of slugCandidates(name, domain)) {
    for (const discoveryProbe of DISCOVERY_PROBES) {
      const hit = await discoveryProbe({ name, slug, fetchFn });
      if (hit) return hit;
    }
  }
  return null;
}

export interface ListOptions {
  /** Explicit names to probe; categories are also read when supplied. */
  names?: string[];
  /** Website domains by normalized name, used as an extra slug candidate. */
  domains?: Map<string, string>;
  /** Company names already in the directory; they are not probed again. */
  known?: Set<string>;
  /** Names probed on an earlier run and found to have no board. */
  skip?: Set<string>;
  limit?: number;
  /** Cap names derived from categories when explicit names are also present. */
  categoryLimit?: number;
  fetchFn?: Fetcher;
  categories?: readonly string[];
  /** Called after each name is probed, for a long first sweep. */
  onProgress?: (done: number, total: number) => void;
  /** Called for each board the moment its probe returns, so it can be stored
   *  and searched before the sweep ends. */
  onHit?: (hit: BoardHit) => void;
  /** Called for every name once its probes are done, so a stopped sweep can
   *  resume instead of repeating them. */
  onChecked?: (name: string) => void;
}

export async function discoverFromList(options: ListOptions = {}): Promise<ListDiscovery> {
  const fetchFn = options.fetchFn ?? fetch;
  const categories = options.categories ?? [];
  const explicit = options.names ?? [];

  const errors: { name: string; message: string }[] = [];
  const seen = new Set<string>();
  const names: string[] = [];
  const categoryNamesFound: string[] = [];
  const add = (name: string, fromCategory: boolean) => {
    const key = norm(name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    names.push(name);
    if (fromCategory) categoryNamesFound.push(name);
  };
  for (const name of explicit) add(name, false);
  if (categories.length) {
    const groups = await Promise.all(
      categories.map(async (category) => {
        try {
          return await categoryNames(category, fetchFn);
        } catch (err) {
          errors.push({ name: category, message: (err as Error).message });
          return [];
        }
      }),
    );
    for (const found of groups) for (const name of found) add(name, true);
  }

  const eligible = (name: string) =>
    !options.known?.has(norm(name)) && !options.skip?.has(norm(name));
  let targets: string[];
  if (explicit.length) {
    const explicitLimit = Math.max(1, options.limit ?? explicit.length);
    const categoryLimit = Math.max(0, options.categoryLimit ?? explicitLimit);
    const categorySet = new Set(categoryNamesFound);
    const unique = new Set<string>();
    targets = [
      ...names.filter((name) => !categorySet.has(name)).filter(eligible).slice(0, explicitLimit),
      ...categoryNamesFound.filter(eligible).slice(0, categoryLimit),
    ].filter((name) => {
      const key = norm(name);
      if (unique.has(key)) return false;
      unique.add(key);
      return true;
    });
  } else {
    const limit = Math.max(1, options.limit ?? 120);
    targets = names.filter(eligible).slice(0, limit);
  }
  const hits: BoardHit[] = [];

  let done = 0;
  const results = await scheduler.map(targets, () => "company", async (name) => {
    try {
      const hit = await probe(name, fetchFn, options.domains?.get(norm(name)));
      if (hit) options.onHit?.(hit);
      return hit;
    } catch (err) {
      errors.push({ name, message: (err as Error).message });
      return null;
    } finally {
      done++;
      options.onChecked?.(name);
      options.onProgress?.(done, targets.length);
    }
  });
  for (const hit of results) if (hit) hits.push(hit);

  return { names: names.length, probed: targets.length, hits, checked: targets, errors };
}
