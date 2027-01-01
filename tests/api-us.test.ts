import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { parse } from "yaml";
import { setConfigDir, templatesDir } from "../src/engine/util.ts";
import { open, saveScores, upsertJobs } from "../src/storage/db.ts";
import type { Job } from "../src/engine/types.ts";
import { startServer } from "../src/server/server.ts";

const dir = mkdtempSync(join(tmpdir(), "jobjade-api-us-"));
writeFileSync(
  join(dir, "market.yaml"),
  readFileSync(join(templatesDir(), "market.us.yaml"), "utf8"),
  "utf8",
);
writeFileSync(
  join(dir, "profile.yaml"),
  [
    "name: Test Candidate",
    "field: it",
    "experience: { total_years: 12, management_years: 4 }",
    "domains: [mobile]",
    "stack: [Kotlin]",
    "locations:",
    "  allowed: []",
    "  regions: [northeast]",
    "  remote_ok: true",
    "  remote_abroad_ok: false",
  ].join("\n"),
  "utf8",
);
const template = parse(
  readFileSync(join(templatesDir(), "market.us.yaml"), "utf8"),
) as {
  location_regions: Record<string, string[]>;
  location_groups: Record<string, string[]>;
  location_labels: Record<string, string>;
};
const regionKeys = Object.keys(template.location_regions);
const groupKeys = (group: string) =>
  regionKeys.filter((key) => template.location_groups[group].includes(key));
writeFileSync(
  join(dir, "tracks.yaml"),
  "tracks:\n  b:\n    label: Senior EM\n    brief: leads a team\n    title_include: [manager]\n",
  "utf8",
);
setConfigDir(dir);

function job(id: string, title: string, over: Partial<Job> = {}): Job {
  return {
    id,
    source: "test",
    company: `Acme ${id}`,
    title,
    url: `https://example.com/${id}`,
    locations: ["New York"],
    remote: false,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "US",
    ...over,
  };
}

const db = open();
upsertJobs(db, [
  job("ny", "Engineering Manager"),
  job("austin", "Platform Lead", { locations: ["Austin"], hybrid: true }),
  job("remote", "Remote Lead", { locations: ["Austin"], remote: true }),
  job("unknown", "US Lead", { locations: ["United States"] }),
  job("emea", "EMEA Lead", { locations: ["Remote - EMEA"], remote: true }),
]);
saveScores(
  db,
  ["ny", "austin", "remote", "unknown", "emea"].map((jobId) => ({
    jobId,
    track: "b",
    score: 80,
    reasons: ["fits"],
    flags: [],
  })),
  "stub",
  "hash",
);

const server = startServer({ port: 0 });
const port = await new Promise<number>((resolve) => {
  if (server.listening) {
    resolve((server.address() as AddressInfo).port);
    return;
  }
  server.once("listening", () => resolve((server.address() as AddressInfo).port));
});
const base = `http://127.0.0.1:${port}`;

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("US state regions validate, expand groups, filter jobs, and clear again", async () => {
  const initial = (await (await fetch(`${base}/api/state`)).json()) as {
    regions: string[];
    remoteAbroad: boolean;
    market: { regions: string[]; groups: Record<string, string[]>; labels: Record<string, string> };
  };
  assert.equal(initial.remoteAbroad, false, "remote-area preference is off by default");
  assert.deepEqual(initial.regions, groupKeys("northeast"), "legacy region key expands");
  assert.deepEqual(initial.market.regions, regionKeys);
  assert.deepEqual(initial.market.groups, template.location_groups);
  assert.deepEqual(initial.market.labels, template.location_labels);

  const switched = await fetch(`${base}/api/market`, json({ market: "us" }));
  assert.equal(switched.status, 200);
  const switchedBody = (await switched.json()) as {
    market: {
      country: string;
      currency: string;
      period: string;
      regions: string[];
      groups: Record<string, string[]>;
      labels: Record<string, string>;
    };
  };
  assert.equal(switchedBody.market.country, "US");
  assert.equal(switchedBody.market.currency, "USD");
  assert.equal(switchedBody.market.period, "year");
  assert.deepEqual(switchedBody.market.regions, regionKeys);
  assert.deepEqual(switchedBody.market.groups, template.location_groups);
  assert.deepEqual(switchedBody.market.labels, template.location_labels);

  const saved = await fetch(
    `${base}/api/regions`,
    json({ regions: ["west", "bogus", "west"] }),
  );
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { regions: groupKeys("west") });
  const savedProfile = parse(readFileSync(join(dir, "profile.yaml"), "utf8")) as {
    locations: { regions: string[] };
  };
  assert.deepEqual(savedProfile.locations.regions, groupKeys("west"));

  const state = (await (await fetch(`${base}/api/state`)).json()) as { regions: string[] };
  assert.deepEqual(state.regions, groupKeys("west"));

  const west = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as {
    jobs: { id: string }[];
    total: number;
  };
  assert.deepEqual(west.jobs.map((entry) => entry.id).sort(), ["unknown"]);
  assert.equal(west.total, 1);

  const south = await fetch(`${base}/api/regions`, json({ regions: ["south"] }));
  assert.deepEqual(await south.json(), { regions: groupKeys("south") });
  const southern = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as {
    jobs: { id: string }[];
    total: number;
  };
  assert.deepEqual(southern.jobs.map((entry) => entry.id).sort(), ["austin", "remote", "unknown"]);
  assert.equal(southern.total, 3);

  const texas = await fetch(`${base}/api/regions`, json({ regions: ["tx"] }));
  assert.deepEqual(await texas.json(), { regions: ["tx"] });
  const texan = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as {
    jobs: { id: string }[];
  };
  assert.deepEqual(texan.jobs.map((entry) => entry.id).sort(), ["austin", "remote", "unknown"]);

  const cleared = await fetch(`${base}/api/regions`, json({ regions: [] }));
  assert.deepEqual(await cleared.json(), { regions: [] });
  const all = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as { total: number };
  assert.equal(all.total, 4, "foreign remote is excluded from the country");

  const hybrid = (await (await fetch(`${base}/api/jobs?min=0&hybrid=1`)).json()) as {
    jobs: { id: string; hybrid: boolean }[];
    total: number;
  };
  assert.deepEqual(hybrid.jobs.map((entry) => entry.id), ["austin"]);
  assert.equal(hybrid.jobs[0].hybrid, true);
  assert.equal(hybrid.total, 1);
  const remoteOnly = (await (await fetch(`${base}/api/jobs?min=0&remote=1`)).json()) as {
    jobs: { id: string }[];
    total: number;
  };
  assert.deepEqual(remoteOnly.jobs.map((entry) => entry.id), ["remote"]);
  assert.equal(remoteOnly.total, 1);
  const bothModes = (await (await fetch(`${base}/api/jobs?min=0&remote=1&hybrid=1`)).json()) as {
    jobs: { id: string }[];
    total: number;
  };
  assert.deepEqual(bothModes.jobs.map((entry) => entry.id).sort(), ["austin", "remote"]);
  assert.equal(bothModes.total, 2, "remote and hybrid combine as a union");

  const invalid = await fetch(`${base}/api/remote-abroad`, json({ remoteAbroad: "yes" }));
  assert.equal(invalid.status, 400);
  const enabled = await fetch(`${base}/api/remote-abroad`, json({ remoteAbroad: true }));
  assert.equal(enabled.status, 200);
  assert.deepEqual(await enabled.json(), { remoteAbroad: true });
  const profileAfter = parse(readFileSync(join(dir, "profile.yaml"), "utf8")) as {
    locations: { remote_abroad_ok: boolean };
  };
  assert.equal(profileAfter.locations.remote_abroad_ok, true);
  const stateAfter = (await (await fetch(`${base}/api/state`)).json()) as {
    remoteAbroad: boolean;
  };
  assert.equal(stateAfter.remoteAbroad, true);
  const opened = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as {
    jobs: { id: string }[];
    total: number;
  };
  assert.deepEqual(opened.jobs.map((entry) => entry.id).sort(), [
    "austin",
    "ny",
    "remote",
    "unknown",
  ]);
  assert.equal(opened.total, 4, "the area preference never includes foreign remote roles");

  await fetch(`${base}/api/regions`, json({ regions: ["west"] }));
  const westOpen = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as {
    jobs: { id: string }[];
  };
  assert.deepEqual(westOpen.jobs.map((entry) => entry.id).sort(), ["remote", "unknown"]);

  const disabled = await fetch(`${base}/api/remote-abroad`, json({ remoteAbroad: false }));
  assert.deepEqual(await disabled.json(), { remoteAbroad: false });
  await fetch(`${base}/api/regions`, json({ regions: [] }));
  const closedAgain = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as { total: number };
  assert.equal(closedAgain.total, 4);
});
