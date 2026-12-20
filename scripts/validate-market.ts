/**
 * Live end-to-end validation for one or every market template.
 *
 * Discovers templates/market.*.yaml generically, then for each country:
 * creates a throwaway config/database, plans with the real model, seeds boards
 * from the live signed company index, collects from live sources, runs the
 * deterministic prefilter, scores a bounded sample with the real model, and
 * renders a real digest. Writes a JSON report and exits non-zero if any
 * country fails.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stringify } from "yaml";
import { availableMarkets } from "../src/engine/setup.ts";
import { loadMarket, loadProfile } from "../src/engine/config.ts";
import { boardToCompany } from "../src/engine/discovery.ts";
import { collect, enabledSourceNames, SOURCES } from "../src/engine/ingest/index.ts";
import { prefilterJobs } from "../src/engine/filter/prefilter.ts";
import { loadPlan, planRun, savePlan, type RunPlan } from "../src/engine/plan.ts";
import { runScore, type ScoreSummary } from "../src/engine/run/score-stage.ts";
import { runDigest, type DigestSummary } from "../src/engine/run/run.ts";
import { defaultOptions } from "../src/engine/run/types.ts";
import { chat, provider, requireModel } from "../src/engine/score/llm.ts";
import { configDir, env, envObject, loadEnv, setConfigDir, templatesDir } from "../src/engine/util.ts";
import { MAX_INDEX_AGE_MS, parseIndex, type CompanyIndex, type IndexBoard } from "../src/index/schema.ts";
import { verifyIndex } from "../src/index/verify.ts";
import { listBoards, open, upsertBoards, upsertJobs, type Db } from "../src/storage/db.ts";
import type { Job, SourceError } from "../src/engine/types.ts";

export interface ValidationCli {
  list: boolean;
  markets: string[];
  reportDir: string;
  maxBoards: number;
  maxJobs: number;
  scoreLimit: number;
  baseUrl: string;
  indexPublicKey: string;
}

export interface ValidationCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface MarketValidationReport {
  market: string;
  ok: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: ValidationCheck[];
  counts: {
    boardsSeeded: number;
    sourcesEnabled: number;
    sourcesWithJobs: number;
    collected: number;
    bounded: number;
    eligible: number;
    scored: number;
    matches: number;
  };
  rejectReasons: Record<string, number>;
  sources: Record<string, number>;
  errors: SourceError[];
  warnings: string[];
  tokens: { in: number; out: number };
  costUsd: number;
  failures: string[];
  reportPath?: string;
}

export interface ValidationDeps {
  fetchIndex: (market: string, baseUrl: string) => Promise<{ payload: string; signature: string }>;
  plan: typeof planRun;
  collect: typeof collect;
  score: typeof runScore;
  digest: typeof runDigest;
}

const DEFAULT_MAX_BOARDS = 3;
const DEFAULT_MAX_JOBS = 80;
const DEFAULT_SCORE_LIMIT = 4;

const positiveInt = (name: string, raw: string | undefined, fallback: number): number => {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
};

/** `--market US`, `--all`, or `--list`; numeric bounds are optional. */
export function parseValidationArgs(
  args: readonly string[],
  envValues: Record<string, string | undefined>,
  available: readonly string[] = availableValidationMarkets(),
): ValidationCli {
  let list = false;
  let all = false;
  const requested: string[] = [];
  let reportDir = envValues.VALIDATION_REPORT_DIR ?? "out/validation";
  let maxBoards = DEFAULT_MAX_BOARDS;
  let maxJobs = DEFAULT_MAX_JOBS;
  let scoreLimit = DEFAULT_SCORE_LIMIT;
  let baseUrl = envValues.VALIDATION_BASE_URL ?? "https://jobjade.com";

  const valueAfter = (index: number, flag: string): string => {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--list") list = true;
    else if (arg === "--all") all = true;
    else if (arg === "--market") requested.push(valueAfter(i++, "--market"));
    else if (arg.startsWith("--market=")) requested.push(arg.slice("--market=".length));
    else if (arg === "--report-dir") reportDir = valueAfter(i++, "--report-dir");
    else if (arg.startsWith("--report-dir=")) reportDir = arg.slice("--report-dir=".length);
    else if (arg === "--max-boards") maxBoards = positiveInt(arg, valueAfter(i++, arg), maxBoards);
    else if (arg.startsWith("--max-boards=")) maxBoards = positiveInt("--max-boards", arg.slice("--max-boards=".length), maxBoards);
    else if (arg === "--max-jobs") maxJobs = positiveInt(arg, valueAfter(i++, arg), maxJobs);
    else if (arg.startsWith("--max-jobs=")) maxJobs = positiveInt("--max-jobs", arg.slice("--max-jobs=".length), maxJobs);
    else if (arg === "--score-limit") scoreLimit = positiveInt(arg, valueAfter(i++, arg), scoreLimit);
    else if (arg.startsWith("--score-limit=")) scoreLimit = positiveInt("--score-limit", arg.slice("--score-limit=".length), scoreLimit);
    else if (arg === "--base-url") baseUrl = valueAfter(i++, "--base-url");
    else if (arg.startsWith("--base-url=")) baseUrl = arg.slice("--base-url=".length);
    else throw new Error(`unknown argument "${arg}"`);
  }
  if (list) {
    return { list, markets: [], reportDir, maxBoards, maxJobs, scoreLimit, baseUrl, indexPublicKey: envValues.INDEX_PUBLIC_KEY ?? "" };
  }
  const codes = all ? available : requested.length ? requested : envValues.MARKET ? [envValues.MARKET] : [];
  if (!codes.length) {
    throw new Error(`specify --market <CODE> or --all. Available: ${available.join(", ")}`);
  }
  const known = new Map(available.map((code) => [code.toUpperCase(), code.toUpperCase()]));
  const markets: string[] = [];
  for (const raw of codes) {
    const code = raw.trim().toUpperCase();
    if (!known.has(code)) {
      throw new Error(`unknown market "${raw}". Available: ${available.join(", ")}`);
    }
    if (!markets.includes(code)) markets.push(code);
  }
  return {
    list,
    markets,
    reportDir,
    maxBoards,
    maxJobs,
    scoreLimit,
    baseUrl,
    indexPublicKey: envValues.INDEX_PUBLIC_KEY ?? "",
  };
}

export function availableValidationMarkets(): string[] {
  return availableMarkets().map((code) => code.toUpperCase());
}

/** Pick a deterministic, bounded set of boards across platforms. */
export function selectIndexBoards(boards: readonly IndexBoard[], limit: number): IndexBoard[] {
  if (limit <= 0) return [];
  const groups = new Map<string, IndexBoard[]>();
  for (const board of boards) {
    const bucket = groups.get(board.ats) ?? [];
    bucket.push(board);
    groups.set(board.ats, bucket);
  }
  for (const bucket of groups.values()) {
    bucket.sort((a, b) => (b.roles ?? 0) - (a.roles ?? 0) || a.ident.localeCompare(b.ident));
  }
  const keys = [...groups.keys()].sort();
  const chosen: IndexBoard[] = [];
  let depth = 0;
  while (chosen.length < limit) {
    let added = false;
    for (const key of keys) {
      const board = groups.get(key)?.[depth];
      if (!board) continue;
      chosen.push(board);
      added = true;
      if (chosen.length === limit) break;
    }
    if (!added) break;
    depth++;
  }
  return chosen;
}

/** Bound collected postings while preserving at least some of every source. */
export function boundJobsBySource(jobs: readonly Job[], limit: number): Job[] {
  if (limit <= 0) return [];
  if (jobs.length <= limit) return [...jobs];
  const groups = new Map<string, Job[]>();
  for (const job of jobs) {
    const bucket = groups.get(job.source) ?? [];
    bucket.push(job);
    groups.set(job.source, bucket);
  }
  const lists = [...groups.values()];
  const chosen: Job[] = [];
  let depth = 0;
  while (chosen.length < limit) {
    let added = false;
    for (const list of lists) {
      const job = list[depth];
      if (!job) continue;
      chosen.push(job);
      added = true;
      if (chosen.length === limit) break;
    }
    if (!added) break;
    depth++;
  }
  return chosen;
}

const VALIDATION_PROFILE = {
  name: "Validation Candidate",
  email: "",
  phone: "",
  field: "it",
  experience: {
    total_years: 12,
    management_years: 5,
    max_team_size: 12,
    employment_status: "open_to_work",
  },
  headline: "Engineering leader building platform and product teams",
  current_title: "Engineering Manager",
  previous_titles: ["Senior Engineering Manager", "Team Lead"],
  domains: ["platform"],
  stack: ["TypeScript", "Node.js", "AWS", "SQL"],
  ai_practice: [],
  people_management: ["mentoring", "hiring"],
  languages: { English: "fluent" },
  citizenship: [],
  comp_floor: null,
  locations: {
    allowed: [],
    regions: [],
    commute_max_minutes: 60,
    remote_ok: true,
    hybrid_ok: true,
    onsite_only_ok: false,
    remote_abroad_ok: false,
  },
  authorization_must_pass: true,
};

function check(checks: ValidationCheck[], name: string, ok: boolean, detail: string): boolean {
  checks.push({ name, ok, detail });
  return ok;
}

async function defaultFetchIndex(
  market: string,
  baseUrl: string,
): Promise<{ payload: string; signature: string }> {
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/companies?market=${encodeURIComponent(market)}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`company index HTTP ${response.status}`);
  const body = (await response.json()) as { payload?: unknown; signature?: unknown };
  if (typeof body.payload !== "string" || typeof body.signature !== "string" || !body.payload || !body.signature) {
    throw new Error("company index is unavailable");
  }
  return { payload: body.payload, signature: body.signature };
}

const DEFAULT_DEPS: ValidationDeps = {
  fetchIndex: defaultFetchIndex,
  plan: planRun,
  collect,
  score: runScore,
  digest: runDigest,
};

export async function validateMarket(
  cli: ValidationCli,
  marketCode: string,
  overrides: Partial<ValidationDeps> = {},
): Promise<MarketValidationReport> {
  const deps = { ...DEFAULT_DEPS, ...overrides };
  const code = marketCode.toUpperCase();
  const startedAt = new Date();
  const started = Date.now();
  const checks: ValidationCheck[] = [];
  const warnings: string[] = [];
  const failures: string[] = [];
  const errors: SourceError[] = [];
  const counts = {
    boardsSeeded: 0,
    sourcesEnabled: 0,
    sourcesWithJobs: 0,
    collected: 0,
    bounded: 0,
    eligible: 0,
    scored: 0,
    matches: 0,
  };
  let rejectReasons: Record<string, number> = {};
  let sources: Record<string, number> = {};
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;
  let digestMarkdown = "";

  const report = (reportPath?: string): MarketValidationReport => ({
    market: code,
    ok: failures.length === 0 && checks.length > 0 && checks.every((entry) => entry.ok),
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    checks,
    counts,
    rejectReasons,
    sources,
    errors,
    warnings,
    tokens: { in: tokensIn, out: tokensOut },
    costUsd,
    failures,
    ...(reportPath ? { reportPath } : {}),
  });

  const dir = mkdtempSync(join(tmpdir(), `jobjade-validation-${code.toLowerCase()}-`));
  const beforeDir = configDir();
  const envValues = envObject();
  const envBefore = {
    ADZUNA_PAGES: envValues.ADZUNA_PAGES,
    JOOBLE_PAGES: envValues.JOOBLE_PAGES,
  };
  let db: Db | null = null;
  let reportPath: string | undefined;
  let finished: MarketValidationReport;
  try {
    reportPath = resolve(cli.reportDir, `${code.toLowerCase()}.json`);
    mkdirSync(cli.reportDir, { recursive: true });
    mkdirSync(join(dir, "out"), { recursive: true });
    const template = join(templatesDir(), `market.${code.toLowerCase()}.yaml`);
    const marketText = readFileSync(template, "utf8");
    writeFileSync(join(dir, "market.yaml"), marketText, "utf8");
    writeFileSync(join(dir, "profile.yaml"), stringify(VALIDATION_PROFILE, { lineWidth: 0 }), "utf8");
    if (envValues.ADZUNA_PAGES === undefined) envValues.ADZUNA_PAGES = "1";
    if (envValues.JOOBLE_PAGES === undefined) envValues.JOOBLE_PAGES = "1";
    setConfigDir(dir);

    if (!provider() || !env("LLM_MODEL")) {
      const ok = check(checks, "model", false, "LLM provider or LLM_MODEL is not configured");
      if (!ok) failures.push("LLM provider or LLM_MODEL is not configured");
      const failed = report(reportPath);
      writeFileSync(reportPath, JSON.stringify(failed, null, 2) + "\n", "utf8");
      return failed;
    }
    const model = requireModel();
    if (check(checks, "model", true, `provider=${provider()} model=${model}`)) {
      // configured; details are already in the check
    }

    const market = loadMarket();
    const marketOk =
      market.country.toUpperCase() === code &&
      Boolean(market.currency && market.comp_period) &&
      enabledSourceNames(market).length > 0;
    check(
      checks,
      "market",
      marketOk,
      `country=${market.country} currency=${market.currency} period=${market.comp_period} sources=${enabledSourceNames(market).join(",")}`,
    );
    counts.sourcesEnabled = enabledSourceNames(market).length;
    if (!marketOk) failures.push("market config is invalid or has no enabled sources");

    const profile = loadProfile();

    // 1. Real plan from the model.
    try {
      const plan = await deps.plan(
        profile,
        market,
        { sources: SOURCES.map((source) => source.name), countries: [market.country] },
        async (system, user, maxTokens) => {
          const result = await chat(system, user, maxTokens);
          tokensIn += result.tokensIn;
          tokensOut += result.tokensOut;
          costUsd += result.costUsd ?? 0;
          return result;
        },
      );
      savePlan(plan);
      const planOk = plan.tracks.length > 0 && Boolean(plan.field.label);
      check(checks, "plan", planOk, `${plan.field.label} · ${plan.tracks.map((track) => track.label).join(" / ")}`);
      if (!planOk) failures.push("plan has no tracks");
    } catch (error) {
      check(checks, "plan", false, (error as Error).message);
      failures.push(`plan failed: ${(error as Error).message}`);
    }
    const plan = loadPlan();
    if (!plan) {
      finished = report(reportPath);
      writeFileSync(reportPath, JSON.stringify(finished, null, 2) + "\n", "utf8");
      return finished;
    }

    // 2. Live signed company index.
    let index: CompanyIndex | null = null;
    try {
      const body = await deps.fetchIndex(code, cli.baseUrl);
      if (cli.indexPublicKey) {
        index = await verifyIndex(body.payload, body.signature, cli.indexPublicKey, {
          market: code,
          maxAgeMs: MAX_INDEX_AGE_MS,
        });
      } else {
        index = parseIndex(JSON.parse(body.payload) as unknown);
        if (index.market.toUpperCase() !== code) throw new Error("the index is for another market");
        warnings.push("INDEX_PUBLIC_KEY is not set; index signature was not verified");
      }
      check(checks, "index", true, `boards=${index.boards.length} builtAt=${index.builtAt}`);
      if (cli.indexPublicKey) check(checks, "index-signature", true, "verified");
      const selected = selectIndexBoards(index.boards, cli.maxBoards);
      db = open();
      upsertBoards(
        db,
        selected.map((board) => ({
          ats: board.ats,
          ident: board.ident,
          name: board.name,
          ...(board.roles ? { openRoles: board.roles } : {}),
        })),
      );
      counts.boardsSeeded = selected.length;
      check(checks, "boards", selected.length > 0, `seeded ${selected.length} of ${index.boards.length} boards`);
      if (!selected.length) failures.push("no boards could be seeded from the company index");
    } catch (error) {
      check(checks, "index", false, (error as Error).message);
      failures.push(`company index failed: ${(error as Error).message}`);
    }

    if (!db) db = open();

    // 3. Live collection from every enabled source.
    let bounded: Job[] = [];
    try {
      const collected = await deps.collect(
        listBoards(db).map(boardToCompany),
        market,
        db,
        [plan.field.label, ...plan.tracks.map((track) => track.label)],
      );
      errors.push(...collected.errors);
      sources = collected.perSource;
      counts.collected = collected.jobs.length;
      counts.sourcesWithJobs = Object.values(collected.perSource).filter((count) => count > 0).length;
      bounded = boundJobsBySource(collected.jobs, cli.maxJobs);
      counts.bounded = bounded.length;
      const collectOk = collected.jobs.length > 0 && counts.sourcesWithJobs > 0;
      check(
        checks,
        "collect",
        collectOk,
        `${collected.jobs.length} body posting(s) from ${counts.sourcesWithJobs}/${counts.sourcesEnabled} source(s) · ${Object.entries(collected.perSource).map(([name, count]) => `${name}=${count}`).join(",")}`,
      );
      if (!collectOk) failures.push("collection returned no postings");
    } catch (error) {
      check(checks, "collect", false, (error as Error).message);
      failures.push(`collection failed: ${(error as Error).message}`);
      bounded = [];
    }

    // 4. Deterministic prefilter.
    const pre = prefilterJobs(bounded, { plan, profile, market, tracks: plan.tracks.filter((track) => track.enabled) });
    counts.eligible = pre.keep.length;
    rejectReasons = pre.rejected.reduce<Record<string, number>>((acc, entry) => {
      acc[entry.reason] = (acc[entry.reason] ?? 0) + 1;
      return acc;
    }, {});
    const prefilterOk = bounded.length > 0 && pre.keep.length > 0;
    check(
      checks,
      "prefilter",
      prefilterOk,
      `eligible=${pre.keep.length} rejected=${pre.rejected.length} reasons=${JSON.stringify(rejectReasons)}`,
    );
    if (!prefilterOk) failures.push("prefilter left no eligible postings");

    // 5. Real model scoring on a bounded sample.
    const toScore = pre.keep.slice(0, cli.scoreLimit);
    if (toScore.length) upsertJobs(db, toScore);
    let scoredOk = false;
    let digestOk = false;
    if (toScore.length) {
      const options = { ...defaultOptions("search"), minScore: 1, maxDigestRows: 10 };
      try {
        const scored = await deps.score(db, { options });
        tokensIn += scored.tokensIn;
        tokensOut += scored.tokensOut;
        costUsd += scored.costUsd;
        counts.scored = scored.scored;
        scoredOk = scored.scored > 0 && scored.failed === 0;
        check(
          checks,
          "score",
          scoredOk,
          `scored=${scored.scored}/${scored.evaluated} failed=${scored.failed} tokens=${scored.tokensIn + scored.tokensOut}`,
        );
        if (scored.failure) failures.push(`scoring failed: ${scored.failure}`);
        else if (!scoredOk) failures.push("model returned no scores");
      } catch (error) {
        check(checks, "score", false, (error as Error).message);
        failures.push(`scoring failed: ${(error as Error).message}`);
      }

      // 6. Real digest.
      if (scoredOk) {
        try {
          const digest = await deps.digest(db, {
            options,
            writeDigest: (markdown: string) => {
              digestMarkdown = markdown;
              return join(dir, "out", "digest.md");
            },
            pushTelegram: async () => false,
          });
          counts.matches = digest.matches;
          digestOk = digest.matches > 0 && digestMarkdown.trim().length > 0;
          check(checks, "digest", digestOk, `matches=${digest.matches} markdown=${digestMarkdown.length} chars`);
          if (!digestOk) failures.push("digest had no matches or no content");
        } catch (error) {
          check(checks, "digest", false, (error as Error).message);
          failures.push(`digest failed: ${(error as Error).message}`);
        }
      } else {
        check(checks, "digest", false, "skipped because scoring failed");
        failures.push("digest could not run");
      }
    } else {
      check(checks, "score", false, "no eligible postings to score");
      check(checks, "digest", false, "skipped because there were no eligible postings");
      failures.push("no eligible postings to score");
    }
    finished = report(reportPath);
    if (digestMarkdown) {
      writeFileSync(join(cli.reportDir, `${code.toLowerCase()}.digest.md`), digestMarkdown, "utf8");
    }
    writeFileSync(reportPath, JSON.stringify(finished, null, 2) + "\n", "utf8");
    return finished;
  } catch (error) {
    failures.push(`validation failed: ${(error as Error).message}`);
    finished = report(reportPath);
    if (reportPath) {
      try {
        writeFileSync(reportPath, JSON.stringify(finished, null, 2) + "\n", "utf8");
      } catch {
        // best-effort report write
      }
    }
    return finished;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors on cleanup
    }
    setConfigDir(beforeDir);
    for (const [key, value] of Object.entries(envBefore)) {
      if (value === undefined) delete envValues[key];
      else envValues[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  loadEnv();
  const available = availableValidationMarkets();
  let cli: ValidationCli;
  try {
    cli = parseValidationArgs(process.argv.slice(2), process.env, available);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
    return;
  }
  if (cli.list) {
    console.log(JSON.stringify(available));
    return;
  }
  let failed = false;
  for (const market of cli.markets) {
    const report = await validateMarket(cli, market);
    const summary = report.ok ? "PASS" : "FAIL";
    console.log(`\n${report.market}: ${summary} (${(report.durationMs / 1000).toFixed(1)}s)`);
    for (const entry of report.checks) {
      console.log(`  ${entry.ok ? "✓" : "✗"} ${entry.name}: ${entry.detail}`);
    }
    for (const warning of report.warnings) console.log(`  ! ${warning}`);
    for (const failure of report.failures) console.log(`  ✗ ${failure}`);
    if (report.reportPath) console.log(`  report: ${report.reportPath}`);
    if (!report.ok) failed = true;
  }
  if (failed) process.exitCode = 1;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
