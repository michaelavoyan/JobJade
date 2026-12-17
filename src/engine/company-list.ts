/**
 * A public company list, used as discovery input.
 *
 * The directory at https://www.israelhightech.com/directory/ is a public,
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
import { getRunSignal } from "./util.ts";

export const ISRAEL_HIGH_TECH_DIRECTORY = "https://www.israelhightech.com/directory/";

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
  const base = `https://${ref}.supabase.co/rest/v1/companies?select=name,domain&status=eq.active&order=name.asc`;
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
export const US_COMPANY_CATEGORIES = [
  "Category:Software companies of the United States",
  "Category:Technology companies of the United States",
  "Category:Information technology companies of the United States",
  "Category:Internet technology companies of the United States",
  "Category:Electronics companies of the United States",
] as const;
const US_CATEGORY_PAGE_CAP = 4;

export async function usTechCompanies(
  fetchFn: typeof fetch = fetch,
): Promise<ListedCompany[]> {
  const titles: string[] = [];
  for (const category of US_COMPANY_CATEGORIES) {
    let continuation: string | undefined;
    for (let page = 0; page < US_CATEGORY_PAGE_CAP; page++) {
      const base = "https://en.wikipedia.org/w/api.php";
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
