import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { STAGES, isStage, type Stage } from "../src/shared/api.ts";
import { BOARD_SEGMENT_IDS, STAGES as DB_STAGES, isStage as dbIsStage } from "../src/storage/db.ts";
import { SEGMENT_IDS } from "../src/shared/segments.ts";
import {
  LLM_PROVIDER_DISPLAY_ORDER,
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
} from "../src/shared/providers.ts";
import { parseEnv } from "../src/shared/env.ts";
import { featureBoundaryViolations, relativeImportsOf } from "./imports.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = join(ROOT, "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test("stages are defined once and storage uses the shared definition", () => {
  assert.equal(DB_STAGES, STAGES);
  assert.equal(dbIsStage, isStage);
  assert.deepEqual([...STAGES], [
    "shortlisted",
    "applied",
    "screening",
    "interview",
    "offer",
    "rejected",
    "skipped",
  ]);
  for (const stage of STAGES) assert.equal(isStage(stage), true);
  assert.equal(isStage("hired"), false);
  const stage: Stage = "offer";
  assert.equal(stage, "offer");
  const stageCount = files(SRC)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/export const STAGES\b/g)])
    .length;
  assert.equal(stageCount, 1, "only shared/api.ts defines STAGES with export const");
});

test("board segment mask order is derived from the shared taxonomy and pinned", () => {
  assert.equal(BOARD_SEGMENT_IDS, SEGMENT_IDS);
  assert.deepEqual([...SEGMENT_IDS], [
    "tech",
    "food",
    "hospitality",
    "healthcare",
    "finance",
    "retail",
    "manufacturing",
    "construction",
    "education",
    "public",
    "logistics",
    "media",
    "energy",
    "services",
    "agriculture",
    "nonprofit",
  ]);
});

test("the index public key has one defining source in index/", () => {
  assert.equal(existsSync(join(SRC, "index", "public-key.ts")), true);
  const definitions = files(SRC)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .filter((file) => /export const INDEX_PUBLIC_KEY\b/.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC, file).split("\\").join("/"));
  assert.deepEqual(definitions, ["index/public-key.ts"]);
  const key = readFileSync(join(SRC, "index", "public-key.ts"), "utf8");
  assert.match(key, /declare const __INDEX_PUBLIC_KEY__: string;/);
  const build = readFileSync(join(SRC, "web", "build.ts"), "utf8");
  assert.doesNotMatch(build, /__INDEX_PUBLIC_KEY__|export const INDEX_PUBLIC_KEY/);
  const api = readFileSync(join(SRC, "engine", "api.ts"), "utf8");
  assert.match(api, /import \{ INDEX_PUBLIC_KEY \} from "\.\.\/index\/public-key\.ts";/);
});

test("provider metadata is the single source for env keys and UI choices", () => {
  assert.deepEqual([...LLM_PROVIDER_IDS], ["anthropic", "opencode", "deepseek", "openai"]);
  assert.deepEqual([...LLM_PROVIDER_DISPLAY_ORDER], ["deepseek", "openai", "anthropic", "opencode"]);
  const expected: Record<string, string> = {
    anthropic: "ANTHROPIC_API_KEY",
    opencode: "OPENCODE_API_KEY",
    deepseek: "DEEPSEEK_API_KEY",
    openai: "OPENAI_API_KEY",
  };
  for (const id of LLM_PROVIDER_IDS) {
    const info = LLM_PROVIDERS[id];
    assert.equal(info.id, id);
    assert.equal(info.envKey, expected[id]);
    assert.ok(info.label);
    assert.match(info.baseUrl, /^https:\/\//);
    const parsed = parseEnv(`${info.envKey}=test-key\nLLM_MODEL=test-model\n`);
    assert.equal(parsed.settings.provider, id);
    assert.equal(parsed.settings.llmKey, "test-key");
  }
});

test("engine and shared DTO shapes come from shared/api.ts", () => {
  const api = readFileSync(join(SRC, "shared", "api.ts"), "utf8");
  assert.match(api, /export interface Comp\b/);
  assert.match(api, /export interface Job\b/);
  assert.match(api, /export interface ScoredJob\b/);
  assert.equal(existsSync(join(SRC, "shared", "jobs.ts")), false);
  const engineSource = readFileSync(join(SRC, "engine", "types.ts"), "utf8");
  assert.match(engineSource, /from "\.\.\/shared\/api\.ts"/);
  assert.doesNotMatch(engineSource, /export interface (Job|ScoredJob|Comp)\b/);
  assert.doesNotMatch(engineSource, /type (Job|ScoredJob|Comp)\s*=/);
});

test("provider-specific hosts and URLs stay in their ingest modules", () => {
  const hosts = [
    "boards-api.greenhouse.io",
    "api.ashbyhq.com",
    "api.lever.co",
    "api.smartrecruiters.com",
    "careers.hibob.com",
    "myworkdayjobs.com",
    "comeet.co",
    "comeet.com",
    "jobs.workable.com",
    "apply.workable.com",
    "remoteok.com",
  ];
  for (const genericPath of [
    "engine/discover-list.ts",
    "engine/discover.ts",
    "engine/ingest/types.ts",
    "engine/ingest/endpoints.ts",
    "engine/ingest/discovery-probe.ts",
    "engine/aggregation/seed-health.ts",
  ]) {
    const generic = readFileSync(join(SRC, genericPath), "utf8");
    for (const host of hosts) {
      assert.ok(!generic.includes(host), `${genericPath} hardcodes provider host ${host}`);
    }
  }
  for (const [host, owner] of [
    ["boards-api.greenhouse.io", "shared/provider-directory.ts"],
    ["api.ashbyhq.com", "shared/provider-directory.ts"],
    ["api.lever.co", "shared/provider-directory.ts"],
    ["api.smartrecruiters.com", "shared/provider-directory.ts"],
    ["careers.hibob.com", "engine/ingest/hibob.ts"],
    ["myworkdayjobs.com", "engine/ingest/workday-board.ts"],
    ["comeet.co", "shared/provider-directory.ts"],
    ["comeet.com", "engine/ingest/comeet.ts"],
    ["jobs.workable.com", "shared/provider-directory.ts"],
    ["remoteok.com", "shared/provider-directory.ts"],
  ] as const) {
    const source = readFileSync(join(SRC, owner), "utf8");
    assert.ok(
      source.includes(host) || source.includes(host.replaceAll(".", "\\.")),
      `${owner} owns provider host ${host}`,
    );
  }
  const registry = readFileSync(join(SRC, "engine", "ingest", "discovery.ts"), "utf8");
  for (const probe of [
    "probeGreenhouseSlug",
    "probeAshbySlug",
    "probeLeverSlug",
    "probeSmartRecruitersSlug",
    "probeHibobSlug",
  ]) {
    assert.ok(registry.includes(probe), `discovery registry includes ${probe}`);
  }
  const detectors = readFileSync(join(SRC, "engine", "ingest", "detect.ts"), "utf8");
  for (const detector of [
    "detectGreenhouse",
    "detectLever",
    "detectAshby",
    "detectWorkday",
    "detectComeet",
    "detectWorkable",
  ]) {
    assert.ok(detectors.includes(detector), `detector registry includes ${detector}`);
  }
});

test("the page has no manual add-company control", () => {
  assert.equal(existsSync(join(SRC, "ui", "components", "AddCompanyForm.tsx")), false);
  for (const file of files(join(SRC, "ui")).filter((path) => /\.(ts|tsx)$/.test(path))) {
    const rel = relative(SRC, file).split("\\").join("/");
    const text = readFileSync(file, "utf8");
    assert.ok(!text.includes("/api/discover"), `${rel} must not wire manual company discovery`);
    assert.ok(!text.includes("discoverCompany"), `${rel} must not expose discoverCompany`);
    assert.ok(!text.includes("AddCompanyForm"), `${rel} must not reference AddCompanyForm`);
  }
});

test("UI query keys are defined only in state/queries.ts", () => {
  const queries = "ui/state/queries.ts";
  for (const file of files(join(SRC, "ui")).filter((path) => /\.(ts|tsx)$/.test(path))) {
    const rel = relative(SRC, file).split("\\").join("/");
    if (rel === queries) continue;
    const text = readFileSync(file, "utf8");
    const call = /\b(?:queryKey|invalidateQueries|cancelQueries|setQueriesData|getQueriesData|getQueryData|setQueryData)\s*[:=(]\s*\{?[^\n;]*?\[\s*["']/g;
    assert.equal(call.test(text), false, `${rel} uses a literal query key instead of keys`);
  }
});

test("UI features do not import sibling feature internals", () => {
  const components = join(SRC, "ui", "components");
  for (const file of files(components).filter((path) => /\.(ts|tsx)$/.test(path))) {
    assert.deepEqual(featureBoundaryViolations(file, components), [], relative(SRC, file));
  }
});

test("feature boundary guard rejects every import form", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-ui-boundary-"));
  try {
    for (const feature of ["matches", "hidden", "learning", "wizard"]) {
      mkdirSync(join(dir, feature), { recursive: true });
    }
    const rejected = [
      'import { HiddenPanel } from "../hidden/HiddenPanel.tsx";',
      "import { LearningPanel } from '../learning/LearningPanel.tsx';",
      'import {\n  HiddenPanel,\n} from "../hidden/HiddenPanel.tsx";',
      'import "../hidden/side-effect.ts";',
      'void import("../learning/LearningPanel.tsx");',
      'export { HiddenPanel } from "../hidden/index.ts";',
      'import { HiddenPanel } from "../hidden";',
    ];
    rejected.forEach((source, index) => {
      const file = join(dir, "matches", `bad-${index}.tsx`);
      writeFileSync(file, source);
      assert.ok(featureBoundaryViolations(file, dir).length > 0, `fixture ${index} must be rejected`);
    });
    const allowed = [
      'import { Loading } from "../Loading.tsx";',
      'import { JobCard } from "./JobCard.tsx";',
      'import { api } from "../../api/client.ts";',
      'import { useEffect } from "react";',
      '// import { HiddenPanel } from "../hidden/HiddenPanel.tsx";\nconst text = \'from "../hidden/HiddenPanel.tsx"\';',
    ];
    allowed.forEach((source, index) => {
      const file = join(dir, "matches", `good-${index}.tsx`);
      writeFileSync(file, source);
      assert.deepEqual(featureBoundaryViolations(file, dir), [], `fixture ${index} must be allowed`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("browser database export uses the typed Db seam", () => {
  const source = readFileSync(join(SRC, "web", "api.ts"), "utf8");
  assert.doesNotMatch(source, /as unknown/);
  assert.match(source, /if \(!db\.export\)/);
});

test("engine API delegates profile and tracks persistence", () => {
  const api = readFileSync(join(SRC, "engine", "api.ts"), "utf8");
  assert.doesNotMatch(api, /profilePath\(/);
  assert.doesNotMatch(api, /"profile\.yaml"|"tracks\.yaml"/);
  assert.doesNotMatch(api, /from "yaml"/);
  assert.doesNotMatch(
    api,
    /readProfileDocument|updateProfileDocument|preserveProfilePreferences|writeProfileDocument|renderProfileYaml|writeProfile\(/,
  );
  assert.match(api, /tracksDebug: loadTracksDebug\(\)/);
  for (const setter of [
    "setProfileField",
    "setProfileRegions",
    "setProfileRemoteAbroad",
    "setProfileInterests",
    "writeUploadedProfile",
  ]) {
    assert.match(api, new RegExp(`${setter}\\(`));
  }
});

function modalMarkupViolations(rel: string, text: string): string[] {
  const violations: string[] = [];
  if (rel === "ui/components/Dialog.tsx") return violations;
  if (rel !== "ui/components/wizard/MarketStep.tsx") {
    if (/\brole\s*=\s*(?:"dialog"|'dialog'|\{\s*["']dialog["']\s*\})/.test(text)) {
      violations.push("ad-hoc dialog role outside Dialog");
    }
  }
  if (text.includes("aria-modal")) violations.push("ad-hoc aria-modal");
  if (text.includes("onboarding-backdrop")) violations.push("duplicated backdrop markup");
  if (/\bwindow\.confirm\b/.test(text)) violations.push("window.confirm bypasses the dialog");
  return violations;
}

test("modal dialogs use the shared accessible primitive", () => {
  for (const file of files(join(SRC, "ui")).filter((path) => /\.(ts|tsx)$/.test(path))) {
    const rel = relative(SRC, file).split("\\").join("/");
    assert.deepEqual(modalMarkupViolations(rel, readFileSync(file, "utf8")), [], rel);
  }
  const primitive = readFileSync(join(SRC, "ui", "components", "Dialog.tsx"), "utf8");
  assert.match(primitive, /role="dialog"/, "Dialog owns role=dialog");
  assert.match(primitive, /aria-modal="true"/, "Dialog owns aria-modal");
  assert.match(primitive, /aria-labelledby/, "Dialog requires a labelledBy or label name");
  assert.match(primitive, /aria-label/, "Dialog supports the aria-label name path");
});

test("modal guard rejects ad-hoc dialog markup and duplicate backdrops", () => {
  for (const markup of [
    '<div role="dialog" aria-label="Area">',
    "<div role={'dialog'}>",
    '<div className="onboarding-backdrop"><div aria-modal="true" /></div>',
    '<button onClick={() => window.confirm("clear?")} />',
  ]) {
    assert.ok(
      modalMarkupViolations("ui/components/Example.tsx", markup).length > 0,
      markup,
    );
  }
  assert.deepEqual(
    modalMarkupViolations(
      "ui/components/wizard/MarketStep.tsx",
      '<div id="region-menu" role="dialog" aria-label={t("Area")}>',
    ),
    [],
    "the documented non-modal region popover stays allowed",
  );
});

test("provider env keys and base URLs are not duplicated outside shared/providers.ts", () => {
  const keys = LLM_PROVIDER_IDS.map((id) => LLM_PROVIDERS[id].envKey);
  const urls = LLM_PROVIDER_IDS.map((id) => LLM_PROVIDERS[id].baseUrl.replace(/^https:\/\//, ""));
  for (const file of files(SRC).filter((path) => /\.(ts|tsx)$/.test(path))) {
    const rel = relative(SRC, file).split("\\").join("/");
    if (rel === "shared/providers.ts") continue;
    const text = readFileSync(file, "utf8");
    for (const key of keys) {
      assert.ok(!text.includes(key), `${rel} repeats provider env key ${key}`);
    }
    // CSP allowlist intentionally names provider origins; it is checked separately.
    if (rel === "shared/security-headers.ts") continue;
    for (const url of urls) {
      assert.ok(!text.includes(url), `${rel} repeats provider URL ${url}`);
    }
  }
});

test("the UI uses network APIs only through the documented API client", () => {
  for (const file of files(join(SRC, "ui")).filter((path) => /\.(ts|tsx)$/.test(path))) {
    const rel = relative(SRC, file).split("\\").join("/");
    if (rel === "ui/api/client.ts") continue;
    const text = readFileSync(file, "utf8");
    assert.equal(
      /\b(?:fetch|sendBeacon)\s*\(|\b(?:XMLHttpRequest|WebSocket)\b/.test(text),
      false,
      `${rel} must use api/client.ts for network calls`,
    );
  }
  const client = readFileSync(join(SRC, "ui", "api", "client.ts"), "utf8");
  assert.equal((client.match(/\bfetch\s*\(/g) ?? []).length, 1, "one fetch transport helper");
  assert.equal(
    (client.match(/\.json\(\)/g) ?? []).length,
    1,
    "responses decode JSON through the validated helper",
  );
});

function llmWireViolations(rel: string, text: string): string[] {
  const forbidden = [
    "api.anthropic.com",
    "opencode.ai",
    "api.deepseek.com",
    "api.openai.com",
    "/chat/completions",
    "anthropic-version",
    "anthropic-dangerous-direct-browser-access",
    "x-api-key",
    "x-opencode-session",
    "prompt_tokens",
    "completion_tokens",
    "input_tokens",
    "output_tokens",
    "stop_reason",
    "choices",
    "ANTHROPIC_API_KEY",
    "OPENCODE_API_KEY",
    "DEEPSEEK_API_KEY",
    "OPENAI_API_KEY",
  ];
  const violations: string[] = [];
  for (const token of forbidden) {
    if (text.includes(token)) violations.push(`${rel} hardcodes provider wire detail ${token}`);
  }
  if (/\bthinking\s*:/.test(text)) violations.push(`${rel} hardcodes provider thinking wire field`);
  if (/\bauthorization\s*:/.test(text)) violations.push(`${rel} hardcodes provider authorization header`);
  if (/\b(?:provider|p)\s*===\s*["'](?:anthropic|opencode|deepseek|openai)["']/.test(text)) {
    violations.push(`${rel} branches on a concrete provider wire protocol`);
  }
  return violations;
}

test("LLM provider wire adapters live only in shared provider modules", () => {
  for (const rel of ["engine/score/llm.ts", "worker/index.ts"]) {
    assert.deepEqual(
      llmWireViolations(rel, readFileSync(join(SRC, rel), "utf8")),
      [],
      rel,
    );
  }
  const wire = readFileSync(join(SRC, "shared", "llm-wire.ts"), "utf8");
  for (const id of LLM_PROVIDER_IDS) {
    assert.ok(new RegExp(`\\b${id}\\s*:`).test(wire), `shared/llm-wire.ts registers ${id}`);
  }
});

test("LLM wire guard rejects hardcoded provider details and branches", () => {
  for (const bad of [
    'fetch("https://api.anthropic.com/v1/messages")',
    "const headers = { authorization: `Bearer ${key}` }",
    "const content = data.choices?.[0]?.message?.content",
    'body:{ ...(provider === "opencode" ? { thinking: { type: "disabled" } } : {}) }',
  ]) {
    assert.ok(llmWireViolations("engine/example.ts", bad).length > 0, bad);
  }
});

// Documented allowlist: provider modules and provider descriptor registries only.
// engine/company-list.ts owns the company-list providers (directory, Wikipedia,
// registry) behind their explicit provider interface. Generic engine, storage,
// worker and security-header files must dispatch via provider hooks/descriptors.
const PROVIDER_MODULE_ALLOWLIST = new Set([
  "engine/company-list.ts",
  "engine/provider-limits.ts",
  "engine/ingest/adzuna.ts",
  "engine/ingest/ashby.ts",
  "engine/ingest/comeet.ts",
  "engine/ingest/greenhouse.ts",
  "engine/ingest/hibob.ts",
  "engine/ingest/jooble.ts",
  "engine/ingest/lever.ts",
  "engine/ingest/provider-registry.ts",
  "engine/ingest/remoteok.ts",
  "engine/ingest/smartrecruiters.ts",
  "engine/ingest/workable.ts",
  "engine/ingest/workday.ts",
  "engine/ingest/workday-board.ts",
  "engine/aggregation/sweep.ts",
  "engine/aggregation/us-registry.ts",
  "engine/aggregation/usaspending.ts",
  "shared/provider-directory.ts",
  "shared/provider-proxies.ts",
  "shared/providers.ts",
]);

const EXTERNAL_PROVIDER_HOSTS = [
  "boards-api.greenhouse.io",
  "api.ashbyhq.com",
  "jobs.ashbyhq.com",
  "api.lever.co",
  "jobs.lever.co",
  "careers.hibob.com",
  "myworkdayjobs.com",
  "comeet.co",
  "comeet.com",
  "jobs.workable.com",
  "apply.workable.com",
  "remoteok.com",
  "api.smartrecruiters.com",
  "jobs.smartrecruiters.com",
  "api.adzuna.com",
  "jooble.org",
  "api.usaspending.gov",
  "usaspending.gov",
  "data.gov.il",
  "data.ny.gov",
  "data.texas.gov",
  "israelhightech.com",
  "supabase.co",
  "en.wikipedia.org",
];

const PROVIDER_NAMES = [
  "comeet",
  "hibob",
  "workday",
  "workable",
  "smartrecruiters",
  "greenhouse",
  "lever",
  "ashby",
  "remoteok",
  "adzuna",
  "jooble",
  "usaspending",
  "israel_registry",
  "us_registries",
  "israel_high_tech",
  "us_wikipedia",
];

test("provider hosts, URLs and board dispatch stay in provider modules and descriptors", () => {
  const scanned = [
    ...files(join(SRC, "engine")),
    ...files(join(SRC, "storage")),
    ...files(join(SRC, "worker")),
    join(SRC, "shared", "security-headers.ts"),
  ].filter((file) => /\.(ts|tsx)$/.test(file));
  const dispatch = new RegExp(
    `\\.(?:ats|source)\\s*===\\s*[\"'](?:${PROVIDER_NAMES.join("|")})[\"']`,
  );
  for (const file of scanned) {
    const rel = relative(SRC, file).split("\\").join("/");
    if (PROVIDER_MODULE_ALLOWLIST.has(rel)) continue;
    const text = readFileSync(file, "utf8");
    for (const host of EXTERNAL_PROVIDER_HOSTS) {
      assert.ok(!text.includes(host), `${rel} hardcodes provider host ${host}`);
    }
    assert.equal(dispatch.test(text), false, `${rel} dispatches directly on a provider name`);
  }
  const policy = readFileSync(join(SRC, "shared", "security-headers.ts"), "utf8");
  assert.ok(policy.includes("providerConnectOrigins()"), "CSP origins come from provider metadata");
  const seedHealth = readFileSync(join(SRC, "engine/aggregation/seed-health.ts"), "utf8");
  for (const name of ["comeet", "hibob", "workday"]) {
    assert.ok(!seedHealth.includes(name), `seed-health must dispatch through provider hooks, found ${name}`);
  }
  const concurrency = readFileSync(join(SRC, "engine/concurrency.ts"), "utf8");
  assert.ok(!concurrency.includes("myworkdayjobs") && !concurrency.includes("workday"));
});
