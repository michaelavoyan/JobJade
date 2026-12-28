/**
 * A public company list, used as discovery input.
 *
 * The public company directory is a public,
 * crawlable index of Israeli tech companies. Its page is a single-page app, so
 * the names come from the same public endpoint its own frontend calls. Nothing
 * is scraped from a job board and no employer data is stored in the repository:
 * names are fetched at runtime and only board hits reach the database.
 *
 * The Supabase anon key is read from the site's own JavaScript at the start of
 * every run. No third-party key lives in this repository, and a rotation at the
 * site cannot leave a stale copy here; if the key cannot be found, the list is
 * skipped and the run continues without it.
 */
import { HttpError, retryAfterMs, scheduler } from "./concurrency.ts";
import { PROVIDER_URLS, supabaseProjectOrigin } from "../shared/provider-directory.ts";
import { getRunSignal } from "./util.ts";

export const ISRAEL_HIGH_TECH_DIRECTORY = `${PROVIDER_URLS.israelHighTech}/directory/`;

const AGENT = "JobJade/0.1 (+https://github.com/michaelavoyan/JobJade)";

/** A request must end when the user stops the run, not only on its own timeout. */
function withRun(signal: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(30_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

export interface ListedCompany {
  name: string;
  domain?: string;
}

function decodePayload(jwt: string): { ref?: string; role?: string } {
  const part = jwt.split(".")[1] ?? "";
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "===".slice((base64.length + 3) % 4);
  try {
    return JSON.parse(atob(padded)) as { ref?: string; role?: string };
  } catch {
    return {};
  }
}

async function text(fetchFn: typeof fetch, url: string): Promise<string> {
  return scheduler.run("directory", async () => {
    const res = await fetchFn(url, {
      headers: { "user-agent": AGENT, accept: "*/*" },
      signal: withRun(getRunSignal()),
    });
    if (!res.ok) {
      throw new HttpError(
        res.status,
        `HTTP ${res.status} for ${url}`,
        retryAfterMs(res.headers.get("retry-after")),
      );
    }
    return res.text();
  }, getRunSignal());
}

/**
 * The key the site ships to every browser: read the page, find its bundle, and
 * take the Supabase anon token whose payload names this project. Anything else
 * in the bundle (analytics ids, unrelated JWTs) is ignored.
 */
async function anonKey(fetchFn: typeof fetch): Promise<{ key: string; ref: string }> {
  const html = await text(fetchFn, ISRAEL_HIGH_TECH_DIRECTORY);
  const src = html.match(/<script[^>]+src="([^"]+\.js)"/i)?.[1];
  if (!src) throw new Error("no script bundle on the directory page");
  const bundleUrl = new URL(src, ISRAEL_HIGH_TECH_DIRECTORY).toString();
  const bundle = await text(fetchFn, bundleUrl);

  for (const candidate of bundle.match(JWT) ?? []) {
    const payload = decodePayload(candidate);
    if (payload.role === "anon" && payload.ref) {
      return { key: candidate, ref: payload.ref };
    }
  }
  throw new Error("no Supabase anon key in the site bundle");
}

/** Every active company in the directory, in pages of 1000. */
export async function israelHighTechCompanies(
  fetchFn: typeof fetch = fetch,
): Promise<ListedCompany[]> {
  const { key, ref } = await anonKey(fetchFn);
  const base = `${supabaseProjectOrigin(ref)}/rest/v1/companies?select=name,domain&status=eq.active&order=name.asc`;
  const rows: { name?: unknown; domain?: unknown }[] = [];

  for (let page = 0; page < 10; page++) {
    const chunk = await scheduler.run("directory", async () => {
      const res = await fetchFn(`${base}&limit=1000&offset=${page * 1000}`, {
        headers: {
          apikey: key,
          authorization: `Bearer ${key}`,
          accept: "application/json",
        },
        signal: withRun(getRunSignal()),
      });
      if (!res.ok) {
        throw new HttpError(
          res.status,
          `company directory HTTP ${res.status}`,
          retryAfterMs(res.headers.get("retry-after")),
        );
      }
      return (await res.json()) as unknown;
    }, getRunSignal());
    if (!Array.isArray(chunk)) throw new Error("company directory returned no list");
    rows.push(...(chunk as { name?: unknown; domain?: unknown }[]));
    if (chunk.length < 1000) break;
  }

  const seen = new Set<string>();
  const companies: ListedCompany[] = [];
  for (const row of rows) {
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    companies.push({
      name,
      domain: typeof row.domain === "string" && row.domain ? row.domain : undefined,
    });
  }
  return companies;
}

/**
 * US technology and software company categories on Wikipedia. The API is
 * public, needs no key, and the names are fetched at runtime; only verified
 * ATS board hits are stored in the directory. This is the US equivalent of the
 * Israeli directory seed and keeps the daily index off metered search APIs.
 */
export const US_COMPANY_LIST = "Wikipedia US technology company categories";
const US_CATEGORY_PAGE_CAP = 4;

async function wikipediaCategoryCompanies(
  categories: readonly string[],
  fetchFn: typeof fetch = fetch,
): Promise<ListedCompany[]> {
  const titles: string[] = [];
  for (const category of categories) {
    let continuation: string | undefined;
    for (let page = 0; page < US_CATEGORY_PAGE_CAP; page++) {
      const base = `${PROVIDER_URLS.wikipedia}/w/api.php`;
      const params = new URLSearchParams({
        action: "query",
        list: "categorymembers",
        cmtitle: category,
        cmlimit: "500",
        cmnamespace: "0",
        format: "json",
        origin: "*",
      });
      if (continuation) params.set("cmcontinue", continuation);
      const data = await scheduler.run("directory", async () => {
        const res = await fetchFn(`${base}?${params.toString()}`, {
          headers: { "user-agent": AGENT, accept: "application/json" },
          signal: withRun(getRunSignal()),
        });
        if (!res.ok) {
          throw new HttpError(
            res.status,
            `company category HTTP ${res.status}`,
            retryAfterMs(res.headers.get("retry-after")),
          );
        }
        return (await res.json()) as {
          query?: { categorymembers?: { title?: unknown }[] };
          continue?: { cmcontinue?: unknown };
        };
      }, getRunSignal());
      for (const member of data.query?.categorymembers ?? []) {
        if (typeof member.title === "string") titles.push(member.title);
      }
      continuation = typeof data.continue?.cmcontinue === "string" ? data.continue.cmcontinue : undefined;
      if (!continuation) break;
    }
  }

  const seen = new Set<string>();
  const companies: ListedCompany[] = [];
  for (const raw of titles) {
    const name = raw.trim();
    if (!name || /^List of\b/i.test(name)) continue;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    companies.push({ name });
  }
  return companies;
}

export async function usTechCompanies(
  fetchFn: typeof fetch = fetch,
  categories: readonly string[] = [],
): Promise<ListedCompany[]> {
  return wikipediaCategoryCompanies(categories, fetchFn);
}

/** Shared Wikipedia category reader used by generic category discovery. */
export async function wikipediaCategoryNames(
  category: string,
  fetchFn: typeof fetch = fetch,
): Promise<string[]> {
  return (await wikipediaCategoryCompanies([category], fetchFn)).map((company) => company.name);
}

/**
 * Israel Corporations Authority registry, published on data.gov.il.
 *
 * The complete register of companies (active filter applied per request) is
 * the broad non-tech seed for the Israeli market. It has no job-board or
 * website field, so it is probed through the same ATS slug verification as the
 * high-tech directory. The public CKAN datastore API answers from any network;
 * attribution: "Contains information from the Israel Corporations Authority —
 * the companies database (מאגר חברות), published on data.gov.il." The dataset
 * licence is data.gov.il "Other (Open)".
 */
export const ISRAEL_REGISTRY = {
  dataset: "ica_companies",
  resourceId: "f004176c-b85f-4542-8901-7b3176f9a054",
  url: `${PROVIDER_URLS.israelRegistry}/dataset/ica_companies`,
  license: "Other (Open)",
  attribution:
    "Contains information from the Israel Corporations Authority — the companies database (מאגר חברות), published on data.gov.il.",
} as const;

const CKAN = `${PROVIDER_URLS.israelRegistry}/api/3/action`;
const REGISTRY_FIELDS = ["מספר חברה", "שם חברה", "שם באנגלית", "סטטוס חברה"];
const REGISTRY_MAX_PAGE = 32_000;

export interface RegistryWindow {
  companies: ListedCompany[];
  total: number;
  offset: number;
  nextOffset: number;
}

export interface RegistryMeta {
  title: string;
  license: string;
  lastModified: string;
}

async function registryJson(fetchFn: typeof fetch, url: string, what: string): Promise<unknown> {
  return scheduler.run("directory", async () => {
    const res = await fetchFn(url, {
      headers: { "user-agent": AGENT, accept: "application/json" },
      signal: withRun(getRunSignal()),
    });
    if (!res.ok) {
      throw new HttpError(
        res.status,
        `${what} HTTP ${res.status}`,
        retryAfterMs(res.headers.get("retry-after")),
      );
    }
    const body = (await res.json()) as { success?: unknown; result?: unknown };
    if (!body || body.success !== true || !body.result || typeof body.result !== "object") {
      throw new Error(`${what} returned success=false`);
    }
    return body.result;
  }, getRunSignal());
}

function cleanRegistryName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/~/g, '"').replace(/\s+/g, " ").trim();
}

/**
 * One bounded page of active companies, ordered by company number so the
 * weekly sweep can advance a stable cursor. Only English-named rows can form
 * ASCII ATS slugs; blank and Hebrew-only rows are skipped in the same pass.
 */
export async function israelRegistryCompanies(
  fetchFn: typeof fetch = fetch,
  options: { offset?: number; limit?: number } = {},
): Promise<RegistryWindow> {
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const limit = Math.min(
    REGISTRY_MAX_PAGE,
    Math.max(1, Math.floor(options.limit ?? REGISTRY_MAX_PAGE)),
  );
  const params = new URLSearchParams({
    resource_id: ISRAEL_REGISTRY.resourceId,
    limit: String(limit),
    offset: String(offset),
    filters: JSON.stringify({ "סטטוס חברה": "פעילה" }),
    sort: "מספר חברה asc",
  });
  const result = (await registryJson(
    fetchFn,
    `${CKAN}/datastore_search?${params.toString()}`,
    "company registry",
  )) as { total?: unknown; records?: unknown };
  const total = Number(result.total);
  if (!Number.isFinite(total) || total < 0 || !Array.isArray(result.records)) {
    throw new Error("company registry response is missing total or records");
  }
  const records = result.records as Record<string, unknown>[];
  if (records.length && REGISTRY_FIELDS.some((field) => !(field in records[0]))) {
    throw new Error("company registry record format changed: required fields are missing");
  }

  const seen = new Set<string>();
  const companies: ListedCompany[] = [];
  for (const record of records) {
    const name = cleanRegistryName(record["שם באנגלית"]);
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (key.length < 3 || seen.has(key)) continue;
    seen.add(key);
    companies.push({ name });
  }
  return {
    companies,
    total,
    offset,
    nextOffset: offset + records.length,
  };
}

/** Current source metadata, used for provenance/attribution in the catalog. */
export async function israelRegistryMeta(
  fetchFn: typeof fetch = fetch,
): Promise<RegistryMeta> {
  const result = (await registryJson(
    fetchFn,
    `${CKAN}/package_show?id=${encodeURIComponent(ISRAEL_REGISTRY.dataset)}`,
    "company registry metadata",
  )) as {
    title?: unknown;
    license_title?: unknown;
    resources?: { id?: unknown; last_modified?: unknown }[];
  };
  const resource = (result.resources ?? []).find(
    (entry) => entry.id === ISRAEL_REGISTRY.resourceId,
  );
  const lastModified =
    typeof resource?.last_modified === "string" && /^\d{4}-\d{2}-\d{2}/.test(resource.last_modified)
      ? resource.last_modified
      : "";
  if (!lastModified) {
    throw new Error("company registry metadata has no last_modified for the resource");
  }
  return {
    title: typeof result.title === "string" ? result.title : ISRAEL_REGISTRY.dataset,
    license: typeof result.license_title === "string" ? result.license_title : ISRAEL_REGISTRY.license,
    lastModified,
  };
}


/** Injection points for provider tests and the pipeline seam. */
export interface CompanyListLoaders {
  israelHighTech: typeof israelHighTechCompanies;
  usWikipedia: typeof usTechCompanies;
}

export const DEFAULT_COMPANY_LIST_LOADERS: CompanyListLoaders = {
  israelHighTech: israelHighTechCompanies,
  usWikipedia: usTechCompanies,
};

/** Explicit company-list providers selectable by market config. */
export interface CompanyListProvider {
  label: string;
  /** True when the provider already reads the market's category list. */
  coversCategories: boolean;
  load: () => Promise<ListedCompany[]>;
}

export function resolveCompanyListProvider(
  key: string,
  categories: readonly string[],
  loaders: CompanyListLoaders = DEFAULT_COMPANY_LIST_LOADERS,
): CompanyListProvider | null {
  if (key === "israel_high_tech") {
    return {
      label: ISRAEL_HIGH_TECH_DIRECTORY,
      coversCategories: false,
      load: () => loaders.israelHighTech(),
    };
  }
  if (key === "us_wikipedia") {
    return {
      label: US_COMPANY_LIST,
      coversCategories: true,
      load: () => loaders.usWikipedia(undefined, categories),
    };
  }
  return null;
}
