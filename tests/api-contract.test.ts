import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Job } from "../src/engine/types.ts";
import { configDir, setConfigDir } from "../src/engine/util.ts";
import { open, saveScores, upsertJobs } from "../src/storage/db.ts";
import { Backend } from "../src/web/api.ts";
import { startServer } from "../src/server/server.ts";
import { LLM_PROVIDER_IDS, LLM_PROVIDERS } from "../src/shared/providers.ts";
import { API_ROUTES } from "../src/shared/api-routes.ts";

const ENV_KEYS = [
  "LLM_MODEL",
  "LLM_PROXY",
  "INDEX_PUBLIC_KEY",
  "PUBLISHED_INDEX_ORIGIN",
  "INDEX_SYNC_TIMEOUT_MS",
  "SYNC_PUBLISHED_INDEX",
  ...LLM_PROVIDER_IDS.map((id) => LLM_PROVIDERS[id].envKey),
] as const;

interface FixtureRequest {
  url: string;
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
}

const FIXTURE_REQUESTS: FixtureRequest[] = [
  { url: "/api/state" },
  { url: "/api/health" },
  { url: "/api/jobs?min=0" },
  { url: "/api/decisions" },
  { url: "/api/learning" },
  { url: "/api/settings" },
  { url: "/api/settings", method: "POST", body: { provider: "deepseek", model: "contract-model" } },
  { url: "/api/settings" },
  { url: "/api/field", method: "POST", body: { field: "product", also: ["sales"] } },
  { url: "/api/regions", method: "POST", body: { regions: ["north", "bogus", "north"] } },
  { url: "/api/remote-abroad", method: "POST", body: { remoteAbroad: true } },
  { url: "/api/interests", method: "POST", body: { interests: ["platform", " node "] } },
  { url: "/api/feedback", method: "POST", body: { jobId: "job-1", label: "skipped", note: "too far and no more adtech" } },
  { url: "/api/decisions?q=lead" },
  { url: "/api/learning" },
  {
    url: "/api/learning/constraint",
    method: "POST",
    body: { id: "domain_penalty:adtech", status: "confirmed" },
  },
  { url: "/api/decisions" },
  { url: "/api/undo", method: "POST", body: { jobId: "job-1" } },
  { url: "/api/decisions" },
  { url: "/api/feedback", method: "POST", body: { jobId: "nope", label: "applied" } },
  { url: "/api/feedback", method: "POST", body: { jobId: "job-1", label: "maybe" } },
  { url: "/api/undo", method: "POST", body: {} },
  { url: "/api/market", method: "POST", body: { market: "usa" } },
  { url: "/api/market", method: "POST", body: { market: "us" } },
  { url: "/api/state" },
  { url: "/api/companies" },
  { url: "/api/companies/sync", method: "POST", body: {} },
  { url: "/api/discover", method: "POST", body: { url: "not-a-url" } },
  { url: "/api/not-a-route" },
];

function job(id: string, title: string): Job {
  return {
    id,
    source: "test",
    company: "Example Corp",
    title,
    url: "https://example.com/job",
    locations: ["Tel Aviv"],
    remote: false,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "IL",
  };
}

function seedFixture(dir: string): void {
  writeFileSync(
    join(dir, "market.yaml"),
    [
      'country: IL',
      'currency: ILS',
      'comp_period: month',
      'country_names: [Israel]',
      'currency_markers: { ILS: ["₪"] }',
      'sources: {}',
      'clearance_patterns: []',
      'exclude_title_patterns: []',
      'city_aliases: { "Tel Aviv": "Tel Aviv", "Haifa": "Haifa" }',
      'location_regions: { center: ["Tel Aviv"], north: ["Haifa"] }',
      'remote_deny_regions: []',
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(dir, "profile.yaml"),
    [
      "name: Test Candidate",
      "cv_file: cv.pdf",
      "field: it",
      "experience: { total_years: 12, management_years: 4 }",
      "domains: [mobile]",
      "stack: [Kotlin]",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(dir, "tracks.yaml"),
    "tracks:\n  b:\n    label: Senior EM\n    brief: leads a team\n    title_include: [manager]\n",
    "utf8",
  );
  setConfigDir(dir);
  const db = open();
  upsertJobs(db, [job("job-1", "Engineering Manager"), job("job-2", "Support Lead")]);
  saveScores(
    db,
    [
      { jobId: "job-1", track: "b", score: 88, reasons: ["fits"], flags: [] },
      { jobId: "job-2", track: "b", score: 40, reasons: ["not a fit"], flags: [] },
    ],
    "stub",
    "hash",
  );
  db.close();
}

function normalise(value: unknown, dir: string): unknown {
  if (typeof value === "string") {
    if (value === dir) return "<config>";
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return "<time>";
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => normalise(entry, dir));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        normalise(entry, dir),
      ]),
    );
  }
  return value;
}

function withSavedEnv<T>(fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  const restore = () => {
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return fn().finally(restore);
}

test("Node server and browser backend return the same route contract", async () => {
  const beforeDir = configDir();
  const browserDir = mkdtempSync(join(tmpdir(), "jobjade-contract-browser-"));
  const serverDir = mkdtempSync(join(tmpdir(), "jobjade-contract-server-"));
  let server: ReturnType<typeof startServer> | null = null;
  try {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/companies")) {
        return new Response(JSON.stringify({ payload: null, signature: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    let browserResponses: { status: number; body: unknown }[];
    try {
      browserResponses = await withSavedEnv(() => {
        seedFixture(browserDir);
        const backend = new Backend("il");
        return (async () => {
          const responses: { status: number; body: unknown }[] = [];
          for (const request of FIXTURE_REQUESTS) {
            const result = await backend.request(
              request.url,
              request.method ?? "GET",
              request.body ?? {},
            );
            responses.push({
              status: result.status,
              body: normalise(JSON.parse(JSON.stringify(result.body)), browserDir),
            });
          }
          backend.db.close();
          return responses;
        })();
      });
    } finally {
      globalThis.fetch = realFetch;
    }

    const serverResponses = await withSavedEnv(async () => {
      seedFixture(serverDir);
      server = startServer({ port: 0, cfgDir: serverDir });
      const port = await new Promise<number>((resolve) => {
        if (server!.listening) resolve((server!.address() as AddressInfo).port);
        else server!.once("listening", () => resolve((server!.address() as AddressInfo).port));
      });
      const base = `http://127.0.0.1:${port}`;
      const responses: { status: number; body: unknown }[] = [];
      for (const request of FIXTURE_REQUESTS) {
        const response = await fetch(`${base}${request.url}`, {
          method: request.method ?? "GET",
          ...(request.method === "POST"
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(request.body ?? {}),
              }
            : {}),
        });
        responses.push({
          status: response.status,
          body: normalise(await response.json(), serverDir),
        });
      }
      return responses;
    });

    assert.equal(serverResponses.length, FIXTURE_REQUESTS.length);
    for (let i = 0; i < FIXTURE_REQUESTS.length; i++) {
      assert.deepEqual(
        serverResponses[i],
        browserResponses[i],
        `${FIXTURE_REQUESTS[i].method ?? "GET"} ${FIXTURE_REQUESTS[i].url}`,
      );
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    setConfigDir(beforeDir);
    rmSync(browserDir, { recursive: true, force: true });
    rmSync(serverDir, { recursive: true, force: true });
  }
});


test("the parity fixture covers every JSON route or names its dedicated transport test", () => {
  const covered = new Set(
    FIXTURE_REQUESTS.map(
      (request) => `${request.method ?? "GET"} ${request.url.split("?")[0]}`,
    ),
  );
  // Binary/stream/reset routes are exercised by server-smoke, upload tests and
  // the browser smoke because they are transport-specific or destructive.
  const dedicated = new Set([
    "GET /api/export",
    "POST /api/cv",
    "POST /api/import",
    "GET /api/run",
    "POST /api/reset",
  ]);
  for (const route of API_ROUTES) {
    const key = `${route.method} ${route.path}`;
    assert.ok(
      covered.has(key) || dedicated.has(key),
      `${key} needs a parity request or a dedicated transport test`,
    );
  }
});
