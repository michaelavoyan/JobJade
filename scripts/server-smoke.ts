/**
 * Local-server browser smoke: real page served by src/server/server.ts against
 * the shared engine API. Covers settings, export/import and run/follow events.
 * Needs `npm run build:ui` and Playwright Chromium.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { loadMarket, loadProfile } from "../src/engine/config.ts";
import { enabledSourceNames } from "../src/engine/ingest/index.ts";
import { planInputKey, savePlan, type RunPlan } from "../src/engine/plan.ts";
import { configDir, setConfigDir } from "../src/engine/util.ts";
import { open, setMeta } from "../src/storage/db.ts";
import { startServer } from "../src/server/server.ts";
import type { AddressInfo } from "node:net";

const PLAN: RunPlan = {
  version: 1,
  createdAt: "2026-12-27T00:00:00.000Z",
  field: { id: "it", label: "Hi-Tech", context: "", excludeTitles: [] },
  tracks: [
    {
      key: "b",
      label: "Engineering Manager",
      enabled: true,
      weight: 1,
      order: 1,
      brief: "leads engineers",
      title_include: ["manager"],
      title_exclude: [],
    },
  ],
  segments: [],
  filters: { locationPolicy: "", seniorityPolicy: "", payPolicy: "" },
  sources: ["greenhouse"],
};

const beforeDir = configDir();
const dir = mkdtempSync(join(tmpdir(), "jobjade-server-smoke-ui-"));
const savedEnv = {
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  LLM_MODEL: process.env.LLM_MODEL,
};
process.env.DEEPSEEK_API_KEY = "sk-smoke";
process.env.LLM_MODEL = "smoke-model";

writeFileSync(
  join(dir, "market.yaml"),
  [
    "country: IL",
    "currency: ILS",
    "comp_period: month",
    'company_list: ""',
    "country_names: [Israel]",
    "currency_markers: { ILS: [₪] }",
    "sources: {}",
    "clearance_patterns: []",
    "exclude_title_patterns: []",
    "city_aliases: {}",
    "remote_deny_regions: []",
  ].join("\n"),
  "utf8",
);
writeFileSync(
  join(dir, "profile.yaml"),
  [
    "name: Test Candidate",
    "cv_file: cv.pdf",
    "field: it",
    "experience: { total_years: 10, management_years: 3 }",
    "domains: [mobile]",
    "stack: [Kotlin]",
  ].join("\n"),
  "utf8",
);
writeFileSync(
  join(dir, "tracks.yaml"),
  "tracks:\n  b:\n    label: Engineering Manager\n    brief: leads engineers\n    title_include: [manager]\n",
  "utf8",
);
setConfigDir(dir);
savePlan(PLAN);
const seedDb = open();
const market = loadMarket();
setMeta(seedDb, "plan.key", planInputKey(loadProfile(), market, enabledSourceNames(market)));
seedDb.close();

const server = startServer({ port: 0, cfgDir: dir });
const port = await new Promise<number>((resolve) => {
  if (server.listening) resolve((server.address() as AddressInfo).port);
  else server.once("listening", () => resolve((server.address() as AddressInfo).port));
});
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();

try {
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#search, #drop", { state: "attached", timeout: 20_000 });

  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible" });
  const model = dialog.getByLabel("Model");
  await model.fill("ui-model");
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/settings") && response.request().method() === "POST",
  );
  await model.blur();
  assert.equal((await saved).status(), 200);
  const key = dialog.locator("#llmKey");
  await key.fill("sk-ui");
  const keySaved = page.waitForResponse(
    (response) => response.url().endsWith("/api/settings") && response.request().method() === "POST",
  );
  await key.blur();
  assert.equal((await keySaved).status(), 200);
  const settings = await page.evaluate(async () => (await fetch("/api/settings")).json());
  assert.equal((settings as { model: string }).model, "ui-model");
  assert.equal((settings as { hasLlmKey: boolean }).hasLlmKey, true);

  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export data" }).click();
  const download = await downloadPromise;
  const exported = join(dir, "ui-export.zip");
  await download.saveAs(exported);
  assert.ok(readFileSync(exported).length > 100, "export writes a zip");

  await page.locator('input[aria-label="Import data file"]').setInputFiles(exported);
  await page.getByRole("dialog", { name: "Replace all data?" }).waitFor({ state: "visible" });
  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Replace data" }).click();
  await reloaded;
  await page.waitForSelector("#search, #drop", { state: "attached", timeout: 20_000 });

  // Import clears settings and the run plan; enter the key again and restore
  // the fixture plan so the offline smoke reuses it without calling a model.
  const afterImport = (await page.evaluate(async () => (await fetch("/api/settings")).json())) as {
    provider: string | null;
    hasLlmKey: boolean;
  };
  assert.equal(afterImport.provider, null);
  assert.equal(afterImport.hasLlmKey, false);
  savePlan(PLAN);
  await page.getByRole("button", { name: "Settings" }).click();
  const settingsAgain = page.getByRole("dialog");
  await settingsAgain.waitFor({ state: "visible" });
  await settingsAgain.getByLabel("Model").fill("ui-model");
  const modelSaved = page.waitForResponse(
    (response) => response.url().endsWith("/api/settings") && response.request().method() === "POST",
  );
  await settingsAgain.getByLabel("Model").blur();
  assert.equal((await modelSaved).status(), 200);
  await settingsAgain.locator("#llmKey").fill("sk-ui");
  const keySavedAgain = page.waitForResponse(
    (response) => response.url().endsWith("/api/settings") && response.request().method() === "POST",
  );
  await settingsAgain.locator("#llmKey").blur();
  assert.equal((await keySavedAgain).status(), 200);
  await settingsAgain.getByRole("button", { name: "Close" }).click();

  // Run through the page's run stream.
  await page.waitForFunction(() => !(document.querySelector("#search") as HTMLButtonElement | null)?.disabled, null, { timeout: 20_000 });
  await page.locator("#search").click();
  await page.waitForFunction(
    () => /Done|scored|matches/i.test(document.querySelector("#searchStatus")?.textContent ?? ""),
    null,
    { timeout: 30_000 },
  );

  // Follow through the same browser origin and SSE contract.
  const follow = await page.evaluate(async () => {
    const response = await fetch("/api/run?action=follow");
    const text = await response.text();
    const done = text.split("\n\n").find((block) => block.includes("event: done"));
    const data = done?.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
    return { status: response.status, done: data ? JSON.parse(data) : null };
  });
  assert.equal(follow.status, 200);
  assert.equal((follow.done as { code: number }).code, 0);
  assert.ok((follow.done as { summary?: unknown }).summary);
  console.log("server-smoke: settings, export/import, run and follow are green");
} finally {
  await browser.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  setConfigDir(beforeDir);
  rmSync(dir, { recursive: true, force: true });
}
