import { test } from "node:test";
import assert from "node:assert/strict";
import type { Job } from "../src/engine/types.ts";
import { envObject } from "../src/engine/util.ts";
import {
  ADZUNA_FEED_PROXY,
  JOOBLE_FEED_PROXY,
  USAJOBS_FEED_PROXY,
  type FeedProxyDescriptor,
} from "../src/shared/provider-proxies.ts";
import {
  collectFeedPages,
  feedConfigured,
  feedNotConfiguredWarning,
  feedPageLimit,
  planFeedKeywords,
} from "../src/engine/ingest/feed-client.ts";

const ENV_KEYS = [
  "ADZUNA_PROXY",
  "ADZUNA_APP_ID",
  "ADZUNA_APP_KEY",
  "ADZUNA_PAGES",
  "JOOBLE_PROXY",
  "JOOBLE_KEY",
  "JOOBLE_PAGES",
  "USAJOBS_PROXY",
  "USAJOBS_API_KEY",
  "USAJOBS_USER_AGENT",
  "USAJOBS_PAGES",
] as const;

async function withEnv<T>(
  values: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const env = envObject();
  const before = new Map(ENV_KEYS.map((key) => [key, env[key]]));
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) delete env[key];
    else env[key] = values[key];
  }
  try {
    return await run();
  } finally {
    for (const key of ENV_KEYS) {
      const value = before.get(key);
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  }
}

function job(id: string): Job {
  return {
    id,
    source: "usajobs",
    company: "Example Agency",
    title: `Role ${id}`,
    url: `https://usajobs.example/${id}`,
    locations: [],
    remote: false,
    hybrid: false,
    description: "",
    lang: "en",
    country: "US",
  };
}

test("feed keywords are trimmed, deduped and capped at four", () => {
  assert.deepEqual(
    planFeedKeywords([" security ", "", "cloud", "security", "data", "platform", "extra"]),
    ["security", "cloud", "data", "platform"],
  );
  assert.deepEqual(planFeedKeywords(undefined), []);
});

async function checkPageLimit<TRequest>(
  descriptor: FeedProxyDescriptor<TRequest>,
  defaultPages: number,
  maxPages: number,
): Promise<void> {
  assert.equal(feedPageLimit(descriptor), defaultPages, descriptor.id);
  await withEnv({ [descriptor.paging.env]: String(maxPages + 5) }, async () => {
    assert.equal(feedPageLimit(descriptor), maxPages, descriptor.id);
  });
  await withEnv({ [descriptor.paging.env]: "0" }, async () => {
    assert.equal(feedPageLimit(descriptor), 1, descriptor.id);
  });
  await withEnv({ [descriptor.paging.env]: "abc" }, async () => {
    assert.equal(feedPageLimit(descriptor), defaultPages, descriptor.id);
  });
}

test("feed page limits come from every descriptor with clamped bounds", async () => {
  await checkPageLimit(ADZUNA_FEED_PROXY, 3, 10);
  await checkPageLimit(JOOBLE_FEED_PROXY, 2, 10);
  await checkPageLimit(USAJOBS_FEED_PROXY, 2, 5);
});

async function checkConfigured<TRequest>(
  descriptor: FeedProxyDescriptor<TRequest>,
): Promise<void> {
  await withEnv({}, async () => {
    assert.equal(feedConfigured(descriptor), false, descriptor.id);
    assert.match(feedNotConfiguredWarning(descriptor), /credentials are not configured/);
  });
  await withEnv({ [descriptor.proxyEnv]: "1" }, async () => {
    assert.equal(feedConfigured(descriptor), true, descriptor.id);
  });
  if (descriptor.credentials.length > 1) {
    await withEnv({ [descriptor.credentials[0]]: "partial" }, async () => {
      assert.equal(feedConfigured(descriptor), false, descriptor.id);
    });
  }
  const complete: Record<string, string> = {};
  for (const key of descriptor.credentials) complete[key] = "value";
  await withEnv(complete, async () => {
    assert.equal(feedConfigured(descriptor), true, descriptor.id);
  });
}

test("feed configuration accepts a proxy flag or every local credential", async () => {
  await checkConfigured(ADZUNA_FEED_PROXY);
  await checkConfigured(JOOBLE_FEED_PROXY);
  await checkConfigured(USAJOBS_FEED_PROXY);
});

async function checkPaging<TRequest>(
  descriptor: FeedProxyDescriptor<TRequest>,
  requestFor: (page: number) => TRequest,
): Promise<void> {
  const paged = {
    ...descriptor,
    paging: { ...descriptor.paging, pageSize: 2 },
  };
  await withEnv({ [descriptor.proxyEnv]: "1", [descriptor.paging.env]: "3" }, async () => {
    const realFetch = globalThis.fetch;
    const paths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      paths.push(path);
      const page =
        descriptor.method === "POST"
          ? String((JSON.parse(String(init?.body ?? "{}")) as { page?: unknown }).page ?? "")
          : (new URL(path, "https://jobjade.com").searchParams.get("page") ?? "");
      const body =
        page === "1"
          ? { rawCount: 2, ids: ["a"] }
          : page === "2"
            ? { rawCount: 2, ids: ["a", "b"] }
            : { rawCount: 1, ids: ["b", "c"] };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const result = await collectFeedPages<TRequest>({
        descriptor: paged,
        queries: [{ label: descriptor.id, requestFor }],
        mapPage(data) {
          const body = data as { rawCount: number; ids: string[] };
          return { jobs: body.ids.map(job), rawCount: body.rawCount };
        },
        warn: () => undefined,
      });
      assert.equal(paths.length, 3, `${descriptor.id} paginates past full raw pages`);
      assert.deepEqual(result.jobs.map((entry) => entry.id), ["a", "b", "c"], descriptor.id);
      assert.deepEqual(result.errors, [], descriptor.id);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
}

test("shared paging works for every feed descriptor", async () => {
  await checkPaging(ADZUNA_FEED_PROXY, (page) => ({ country: "us", page }));
  await checkPaging(JOOBLE_FEED_PROXY, (page) => ({
    keywords: "security",
    location: "US",
    page,
  }));
  await checkPaging(USAJOBS_FEED_PROXY, (page) => ({ keyword: "security", page }));
});
