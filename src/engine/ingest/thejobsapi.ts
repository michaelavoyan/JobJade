import type { Market } from "../config.ts";
import type { Comp, Job } from "../types.ts";
import { buildJob } from "../enrich/index.ts";
import { anySignal, env, getRunSignal } from "../util.ts";
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";
import { asArray, pick, type Source, type SourceResult } from "./types.ts";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function salary(raw: unknown): Comp | undefined {
  const amount = pick(raw, ["min"]);
  const period = text(pick(raw, ["period"])).toLowerCase();
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) return;
  if (pick(raw, ["currency"]) !== "USD") return;
  if (period === "year" || period === "month" || period === "day" || period === "hour") {
    return { amount, currency: "USD", period };
  }
}

function mapJob(row: unknown, market: Market): Job | undefined {
  const title = text(pick(row, ["title"]));
  const company = text(pick(row, ["organization"]));
  const url = URL.parse(text(pick(row, ["url"])));
  if (!title || !company || pick(row, ["country"]) !== "US") return;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
  const locations = asArray(pick(row, ["locations"]))
    .filter((loc) => pick(loc, ["country"]) === "US")
    .map((loc) => text(pick(loc, ["label"])))
    .filter(Boolean);
  return buildJob({
    source: "thejobsapi",
    title,
    company,
    url: url.href,
    locations,
    remote: pick(row, ["remote"]) === true,
    postedAt: text(pick(row, ["posted_at"])) || undefined,
    description: text(pick(row, ["description_text"])),
    comp: salary(pick(row, ["salary"])),
  }, market);
}

async function fetchPage(key: string, cursor: string): Promise<unknown> {
  const url = new URL(key ? "https://api.thejobsapi.com/v1/jobs" : "https://api.thejobsapi.com/v1/demo/jobs");
  if (key) url.searchParams.set("country", "US");
  url.searchParams.set("limit", "100");
  if (cursor) url.searchParams.set("cursor", cursor);
  return scheduler.run("thejobsapi", async () => {
    const response = await fetch(url.href, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      redirect: "error",
      signal: anySignal(AbortSignal.timeout(20_000), getRunSignal()),
    });
    if (!response.ok) {
      throw new HttpError(response.status, `HTTP ${response.status}`, retryAfterMs(response.headers.get("retry-after")));
    }
    return response.json();
  }, getRunSignal());
}

export const thejobsapi: Source = {
  name: "thejobsapi",
  label: "The Jobs API",
  feed: true,

  async fetch(ctx) {
    const result: SourceResult = { jobs: [], errors: [] };
    const mode = env("THEJOBSAPI_MODE");
    const key = mode === "account" ? env("THEJOBSAPI_KEY")?.trim() : "";
    const pages = Number(env("THEJOBSAPI_PAGES", "1"));
    if (ctx.market.country !== "US") {
      ctx.warn("thejobsapi: only the US market is supported");
    } else if (mode !== "preview" && mode !== "account") {
      ctx.warn("thejobsapi: set THEJOBSAPI_MODE to preview or account");
    } else if (mode === "account" && !key) {
      ctx.warn("thejobsapi: account mode needs THEJOBSAPI_KEY");
    } else if (!Number.isInteger(pages) || pages < 1 || pages > 5) {
      ctx.warn("thejobsapi: THEJOBSAPI_PAGES must be an integer from 1 to 5");
    } else {
      let cursor = "";
      let received = 0;
      const seen = new Set<string>();
      for (let page = 0; page < pages; page++) {
        try {
          const data = await fetchPage(key ?? "", cursor);
          const rows = pick(data, ["jobs"]);
          if (!Array.isArray(rows)) throw new Error();
          for (const row of rows) {
            const job = mapJob(row, ctx.market);
            if (job) result.jobs.push(job);
          }
          received += rows.length;
          const size = pick(pick(data, ["sample"]), ["size"]);
          if (mode === "preview" && typeof size === "number" && received >= size) break;
          cursor = text(pick(data, ["next_cursor"]));
          if (!cursor || seen.has(cursor) || (key && cursor.includes(key))) break;
          seen.add(cursor);
        } catch (error) {
          const message = error instanceof HttpError ? error.message : "Unable to load jobs";
          result.errors.push({ source: "thejobsapi", message });
          break;
        }
      }
    }
    return result;
  },
};
