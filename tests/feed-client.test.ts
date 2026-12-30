import { test } from "node:test";
import assert from "node:assert/strict";
import type { Job } from "../src/engine/types.ts";
import { envObject } from "../src/engine/util.ts";
import { USAJOBS_FEED_PROXY, type UsaJobsFeedRequest } from "../src/shared/provider-proxies.ts";
import {
  collectFeedPages,
  feedConfigured,
  feedNotConfiguredWarning,
  feedPageLimit,
  planFeedKeywords,
} from "../src/engine/ingest/feed-client.ts";

const ENV_KEYS = [
  "USAJOBS_PROXY",
  "USAJOBS_API_KEY",
  "USAJOBS_USER_AGENT",
  "USAJOBS_PAGES",
] as const;

async function withEnv<T>(
  values: Partial<Record<(typeof ENV_KEYS)[number], string>>,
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

test("feed page limits come from descriptor paging env with clamped bounds", async () => {
  assert.equal(feedPageLimit(USAJOBS_FEED_PROXY), 2);
  await withEnv({ USAJOBS_PAGES: "4" }, async () => {
    assert.equal(feedPageLimit(USAJOBS_FEED_PROXY), 4);
  });
  await withEnv({ USAJOBS_PAGES: "99" }, async () => {
    assert.equal(feedPageLimit(USAJOBS_FEED_PROXY), 5);
  });
  await withEnv({ USAJOBS_PAGES: "0" }, async () => {
    assert.equal(feedPageLimit(USAJOBS_FEED_PROXY), 1);
  });
  await withEnv({ USAJOBS_PAGES: "abc" }, async () => {
    assert.equal(feedPageLimit(USAJOBS_FEED_PROXY), 2);
  });
});

test("feed configuration accepts a proxy flag or complete local credentials", async () => {
  await withEnv({}, async () => {
    assert.equal(feedConfigured(USAJOBS_FEED_PROXY), false);
    assert.match(feedNotConfiguredWarning(USAJOBS_FEED_PROXY), /credentials are not configured/);
  });
  await withEnv({ USAJOBS_PROXY: "1" }, async () => {
    assert.equal(feedConfigured(USAJOBS_FEED_PROXY), true);
  });
  await withEnv({ USAJOBS_API_KEY: "key" }, async () => {
    assert.equal(feedConfigured(USAJOBS_FEED_PROXY), false);
  });
  await withEnv({ USAJOBS_API_KEY: "key", USAJOBS_USER_AGENT: "ops@example.test" }, async () => {
    assert.equal(feedConfigured(USAJOBS_FEED_PROXY), true);
  });
});

test("shared paging stops on raw page size, dedupes overlap and skips configured proxy limits", async () => {
  const descriptor = {
    ...USAJOBS_FEED_PROXY,
    paging: { ...USAJOBS_FEED_PROXY.paging, pageSize: 2 },
  };
  await withEnv({ USAJOBS_PROXY: "1", USAJOBS_PAGES: "3" }, async () => {
    const realFetch = globalThis.fetch;
    const paths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = String(input);
      paths.push(path);
      const page = new URL(path, "https://jobjade.com").searchParams.get("page");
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
      const result = await collectFeedPages<UsaJobsFeedRequest>({
        descriptor,
        queries: [{ label: "security", requestFor: (page) => ({ keyword: "security", page }) }],
        mapPage(data) {
          const body = data as { rawCount: number; ids: string[] };
          return { jobs: body.ids.map(job), rawCount: body.rawCount };
        },
        warn: () => undefined,
      });
      assert.equal(paths.length, 3, "a full raw page paginates even when one raw row maps to no job");
      assert.deepEqual(result.jobs.map((entry) => entry.id), ["a", "b", "c"]);
      assert.deepEqual(result.errors, []);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
