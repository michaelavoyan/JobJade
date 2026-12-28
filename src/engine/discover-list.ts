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
import type { DiscoveryHit } from "./ingest/discovery-probe.ts";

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
  /** Provider-owned category reader; required when categories are supplied. */
  loadCategoryNames?: (category: string, fetchFn: Fetcher) => Promise<string[]>;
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
  const explicitUnique: string[] = [];
  const categoryNamesFound: string[] = [];
  const add = (name: string, fromCategory: boolean) => {
    const key = norm(name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    if (fromCategory) categoryNamesFound.push(name);
    else explicitUnique.push(name);
  };
  for (const name of explicit) add(name, false);
  const readCategories =
    categories.length > 0 && !(explicitUnique.length > 0 && options.categoryLimit === 0);
  if (readCategories) {
    if (!options.loadCategoryNames) {
      throw new Error("loadCategoryNames is required to read discovery categories");
    }
    const loader = options.loadCategoryNames;
    const groups = await Promise.all(
      categories.map(async (category) => {
        try {
          return await loader(category, fetchFn);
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
  if (explicitUnique.length) {
    const explicitLimit = Math.max(1, options.limit ?? explicitUnique.length);
    const categoryLimit = Math.max(0, options.categoryLimit ?? explicitLimit);
    targets = [
      ...explicitUnique.filter(eligible).slice(0, explicitLimit),
      ...categoryNamesFound.filter(eligible).slice(0, categoryLimit),
    ];
  } else {
    const limit = Math.max(1, options.limit ?? 120);
    targets = categoryNamesFound.filter(eligible).slice(0, limit);
  }
  const hits: BoardHit[] = [];
  let done = 0;
  let failed = false;
  let failure: unknown;
  const stop = new AbortController();
  const fail = (error: unknown) => {
    if (!failed) {
      failed = true;
      failure = error;
      stop.abort();
    }
  };
  const tasks = targets.map((name) =>
    scheduler.run(
      "company",
      async () => {
        if (failed) return null;
        let hit: BoardHit | null = null;
        try {
          hit = await probe(name, fetchFn, options.domains?.get(norm(name)));
        } catch (err) {
          if (!failed) errors.push({ name, message: (err as Error).message });
        }
        if (failed) return null;
        try {
          if (hit) options.onHit?.(hit);
          done++;
          options.onChecked?.(name);
          options.onProgress?.(done, targets.length);
        } catch (err) {
          fail(err);
          throw err;
        }
        return hit;
      },
      stop.signal,
    ),
  );
  const settled = await Promise.allSettled(tasks);
  if (failed) throw failure;
  for (const outcome of settled) {
    if (outcome.status === "fulfilled" && outcome.value) hits.push(outcome.value);
  }

  return {
    names: explicitUnique.length + categoryNamesFound.length,
    probed: targets.length,
    hits,
    checked: targets,
    errors,
  };
}
