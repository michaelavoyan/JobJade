/**
 * Discovery from company names, with or without a search key.
 *
 * A search provider finds careers pages by query, which is precise. This path
 * takes a public list of companies, derives the slugs their ATS might use, and
 * probes the public APIs. No job board is scraped, and every hit is verified
 * against the company it claims to be.
 *
 * Measured yield on the original three platforms: roughly one live board per
 * fifteen names. The number is reported, not hidden.
 */
import { anySignal, env, getRunSignal } from "./util.ts";
import { keyForUrl, scheduler } from "./concurrency.ts";
import { atsJson } from "./ingest/ats-fetch.ts";

const CATEGORIES = [
  "Category:Technology_companies_of_Israel",
  "Category:Software_companies_of_Israel",
  "Category:Companies_of_Israel",
];

export interface BoardHit {
  name: string;
  source: "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "workable" | "hibob";
  ident: string;
  openRoles: number;
}

export interface ListDiscovery {
  names: number;
  probed: number;
  hits: BoardHit[];
  /** The names actually probed, so the caller can remember them. */
  checked: string[];
  errors: { name: string; message: string }[];
}

type Fetcher = typeof fetch;

const norm = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");

const LEGAL = /\b(ltd|inc|corp|corporation|limited|llc|plc|group|technologies|technology|software|systems|solutions|international)\b/gi;

/** The company will have registered its board under one of these. */
export function slugCandidates(name: string, domain?: string): string[] {
  const stripped = name.replace(LEGAL, " ");
  const words = stripped.split(/\s+/).filter(Boolean);
  const site = domain ? domain.replace(/^www\./, "").split(".")[0] : "";
  const candidates = [
    norm(name),
    norm(stripped),
    norm(words.slice(0, 2).join(" ")),
    norm(words[0] ?? ""),
    norm(site),
  ];
  return [...new Set(candidates)].filter((slug) => slug.length >= 3 && slug.length <= 32);
}

/**
 * A board is only accepted when the name it reports contains the company we
 * asked for. Slugs collide, and adding the wrong employer is worse than adding
 * none.
 */
export function sameCompany(expected: string, actual: string): boolean {
  const a = norm(expected);
  const b = norm(actual);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const tokens = expected.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  return tokens.some((token) => b.includes(token));
}

/** Wikipedia answers 429 without a descriptive agent; the ATS APIs do not care. */
const AGENT = "JobJade/0.1 (+https://github.com/michaelavoyan/JobJade)";

async function get(
  fetchFn: Fetcher,
  url: string,
  headers: Record<string, string> = {},
): Promise<Response | null> {
  try {
    return await scheduler.run(keyForUrl(url), () =>
      fetchFn(url, {
        headers: { "user-agent": AGENT, ...headers },
        signal: anySignal(AbortSignal.timeout(12_000), getRunSignal()),
      }),
      getRunSignal(),
    );
  } catch {
    return null;
  }
}

/** JSON that works behind the Worker proxy on the site, where a host may not
 *  send CORS headers. In Node the injected fetcher stays in charge. */
async function boardJson(
  fetchFn: Fetcher,
  url: string,
  headers: Record<string, string> = {},
): Promise<unknown | null> {
  if (env("ATS_PROXY")) {
    try {
      return await atsJson(url, headers);
    } catch {
      return null;
    }
  }
  const res = await get(fetchFn, url, headers);
  if (!res?.ok) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function pageTitle(fetchFn: Fetcher, url: string): Promise<string> {
  const res = await get(fetchFn, url);
  if (!res?.ok) return "";
  const html = await res.text();
  return html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() ?? "";
}

/** Company names from a Wikipedia category, through the public API. */
async function categoryNames(category: string, fetchFn: Fetcher): Promise<string[]> {
  const url =
    "https://en.wikipedia.org/w/api.php?action=query&list=categorymembers" +
    `&cmtitle=${encodeURIComponent(category)}&cmlimit=500&format=json`;
  const res = await get(fetchFn, url);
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
    const gh = await get(fetchFn, `https://boards-api.greenhouse.io/v1/boards/${slug}`);
    if (gh?.ok) {
      const board = (await gh.json()) as { name?: string };
      if (sameCompany(name, board.name ?? "")) {
        const jobs = await get(
          fetchFn,
          `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=false`,
        );
        const list = jobs?.ok ? ((await jobs.json()) as { jobs?: unknown[] }).jobs ?? [] : [];
        // A board with no openings is not supply; adding it only creates noise.
        if (list.length === 0) continue;
        return { name: board.name ?? name, source: "greenhouse", ident: slug, openRoles: list.length };
      }
    }

    const ashby = await get(fetchFn, `https://api.ashbyhq.com/posting-api/job-board/${slug}`);
    if (ashby?.ok) {
      const data = (await ashby.json()) as { jobs?: unknown[] };
      const count = data.jobs?.length ?? 0;
      if (count) {
        const title = await pageTitle(fetchFn, `https://jobs.ashbyhq.com/${slug}`);
        if (title ? sameCompany(name, title) : norm(name) === slug) {
          return { name, source: "ashby", ident: slug, openRoles: count };
        }
      }
    }

    const lever = await get(fetchFn, `https://api.lever.co/v0/postings/${slug}?mode=json`);
    if (lever?.ok) {
      const data = await lever.json();
      const count = Array.isArray(data) ? data.length : 0;
      if (count) {
        const title = await pageTitle(fetchFn, `https://jobs.lever.co/${slug}`);
        if (title ? sameCompany(name, title) : norm(name) === slug) {
          return { name, source: "lever", ident: slug, openRoles: count };
        }
      }
    }

    const sr = (await boardJson(
      fetchFn,
      `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=100`,
    )) as { totalFound?: number; content?: { company?: { name?: string } }[] } | null;
    if (sr) {
      const count = Number(sr.totalFound ?? sr.content?.length ?? 0);
      const actual = sr.content?.[0]?.company?.name ?? "";
      if (count > 0 && actual && sameCompany(name, actual)) {
        return { name: actual, source: "smartrecruiters", ident: slug, openRoles: count };
      }
    }

    const wk = (await boardJson(
      fetchFn,
      `https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`,
    )) as { name?: string; jobs?: unknown[] } | null;
    if (wk) {
      const count = wk.jobs?.length ?? 0;
      if (count > 0 && wk.name && sameCompany(name, wk.name)) {
        return { name: wk.name, source: "workable", ident: slug, openRoles: count };
      }
    }

    const hb = (await boardJson(
      fetchFn,
      `https://${slug}.careers.hibob.com/api/job-ad`,
      { companyidentifier: slug },
    )) as { jobAdDetails?: unknown[] } | null;
    if (hb) {
      const count = hb.jobAdDetails?.length ?? 0;
      // HiBob publishes no company name; the tenant has to be the name itself.
      if (count > 0 && norm(name) === slug) {
        return { name, source: "hibob", ident: slug, openRoles: count };
      }
    }
  }
  return null;
}

export interface ListOptions {
  /** Explicit names to probe. When set, the Wikipedia categories are not read. */
  names?: string[];
  /** Website domains by normalized name, used as an extra slug candidate. */
  domains?: Map<string, string>;
  /** Company names already in the directory; they are not probed again. */
  known?: Set<string>;
  /** Names probed on an earlier run and found to have no board. */
  skip?: Set<string>;
  limit?: number;
  fetchFn?: Fetcher;
  categories?: string[];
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
  const categories = options.categories ?? CATEGORIES;

  const errors: { name: string; message: string }[] = [];
  const seen = new Set<string>();
  const names: string[] = [];
  const sources = options.names?.length
    ? [options.names]
    : await Promise.all(
        categories.map(async (category) => {
          try {
            return await categoryNames(category, fetchFn);
          } catch (err) {
            errors.push({ name: category, message: (err as Error).message });
            return [];
          }
        }),
      );
  for (const found of sources) {
    for (const name of found) {
      const key = norm(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
  }

  const limit = Math.max(1, options.limit ?? (options.names?.length ? options.names.length : 120));
  const targets = names
    .filter((name) => !options.known?.has(norm(name)) && !options.skip?.has(norm(name)))
    .slice(0, limit);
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
