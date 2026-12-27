import { CV_FORMAT_HINT, CV_SIZE_MB, MAX_ARCHIVE_ENTRIES, MAX_CV_BYTES, MAX_IMPORT_BYTES, MAX_IMPORT_UNCOMPRESSED_BYTES, safeCvFilename } from "../shared/upload.ts";
import { unzipBounded } from "./profile/archive.ts";
import { join } from "node:path";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { parse, stringify } from "yaml";
import { strFromU8, strToU8, zipSync } from "fflate";
import {
  countScored,
  findJobByPrefix,
  getJob,
  isStage,
  listBoards,
  listConstraints,
  listDecisions,
  open,
  proposeConstraints,
  recordDecision,
  rejectSummary,
  rejectTitles,
  setConstraintStatus,
  shadowPairs,
  STAGES,
  stats,
  topScored,
  upsertBoards,
  type Db,
  getMeta,
  setMeta,
} from "../storage/db.ts";
import {
  invalidFieldSelection,
  fieldsWithTracks,
  loadMarket,
  loadProfile,
  loadTracks,
} from "./config.ts";
import {
  marketEligibility,
  selectedRegionKeys,
  selectedRegions,
} from "./filter/location.ts";
import { availableMarkets, initConfig } from "./setup.ts";
import { loadPlan, plannedProfile } from "./plan.ts";
import { getActiveMarket, setActiveMarket } from "../shared/market.ts";
import { captureSentryError } from "../shared/sentry.ts";
import type {
  JobsResponse,
  MarketSummary,
  ProfileSummary,
  StateResponse,
} from "../shared/api.ts";
import { isRunAction } from "../shared/api-routes.ts";
import { detect } from "./discover.ts";
import { buildLearning, LEARNING_VERSION } from "./learn.ts";
import { classifyNote, describeConstraint, type ConstraintKind } from "./notes.ts";
import { shadowStats } from "./report.ts";
import { runAll, runFollow, runScan } from "./pipeline.ts";
import { runSummary } from "./run/summary.ts";
import { clearAllDecisions, clearDecision } from "./decisions.ts";
import { enabledSources } from "./ingest/index.ts";
import { defaultOptions } from "./run/types.ts";
import { verifyIndex } from "../index/verify.ts";
import { MAX_INDEX_AGE_MS } from "../index/schema.ts";
import { INDEX_PUBLIC_KEY } from "../index/public-key.ts";
import { withEnvTuning } from "./run/tuning.ts";
import { provider } from "./score/llm.ts";
import { extractProfile, readCv } from "./profile/extract.ts";
import { profilePath, renderProfileYaml, writeProfile } from "./profile/write.ts";
import {
  configDir,
  env,
  setLogSink,
  setWarnSink,
  templatesDir,
  today,
} from "./util.ts";
import {
  loadSettings,
  saveSettings,
  settingsView,
  applySettings,
  clearProviderEnv,
  type Settings,
} from "./settings.ts";

export interface ApiSentryConfig {
  dsn: string;
  usDsn: string;
  release: string;
}

/**
 * Platform operations the API core cannot do through the shared filesystem
 * layer: database blob swap, browser storage persistence, reset and Sentry.
 */
export interface ApiBackendAdapter {
  exportDatabase(db: Db): Uint8Array;
  readDatabase(): Promise<Uint8Array | null>;
  writeDatabase(bytes: Uint8Array | null): Promise<void>;
  flushFs(): Promise<void>;
  reset(): Promise<Db | null>;
  fetchIndex?: (
    market: string,
  ) => Promise<{ payload?: unknown; signature?: unknown } | null>;
  sentry: ApiSentryConfig;
  source: "browser" | "web-worker" | "cloudflare-worker" | "node";
}

export interface ApiBackendOptions {
  adapter: ApiBackendAdapter;
  initialMarket?: string;
  /** Apply settings.json over the environment on startup (Node server). */
  applyStoredSettings?: boolean;
}

/** Refresh the in-worker market used by Sentry routing; broken config keeps the last value. */
function refreshMarket(): string | undefined {
  try {
    const country = loadMarket().country;
    setActiveMarket(country);
  } catch {
    // A broken market config must not throw while reporting errors.
  }
  return getActiveMarket();
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

type Body = Record<string, unknown>;

/** One canonical HTTP API implementation used by the browser worker and Node server. */
export class ApiBackend {
  readonly adapter: ApiBackendAdapter;
  db: Db;
  running = false;
  private readonly applyStoredSettings: boolean;

  constructor(options: ApiBackendOptions) {
    this.adapter = options.adapter;
    this.applyStoredSettings = options.applyStoredSettings === true;
    // Fresh storage starts from the shipped templates and the first-run market;
    // existing config keeps whatever the user chose.
    try {
      initConfig(configDir(), options.initialMarket ?? "il");
    } catch {
      // A market that cannot be initialised surfaces when the engine reads it.
    }
    if (this.applyStoredSettings) {
      const saved = loadSettings();
      if (Object.keys(saved).length) applySettings(saved);
    }
    this.db = open();
  }

  private capture(
    error: unknown,
    operation: string,
    route?: string,
    market?: string,
  ): Promise<boolean> {
    return captureSentryError(
      this.adapter.sentry,
      error,
      {
        source: this.adapter.source,
        operation,
        ...(route ? { route } : {}),
        ...(market ? { market } : {}),
      },
    );
  }

  async request(url: string, method: string, body: Body = {}): Promise<ApiResponse> {
    let parsed: URL;
    try {
      parsed = new URL(url, "http://local");
    } catch {
      return { status: 400, body: { error: "invalid request URL" } };
    }
    const path = parsed.pathname;

    if (path === "/api/state" && method === "GET") return this.state();
    if (path === "/api/reset" && method === "POST") {
      if (this.running) return { status: 409, body: { error: "a run is in progress" } };
      this.db.close();
      const fresh = await this.adapter.reset();
      clearProviderEnv();
      if (fresh) this.db = fresh;
      return { status: 200, body: { ok: true } };
    }
    if (path === "/api/jobs" && method === "GET") return this.jobs(parsed);
    if (path === "/api/health" && method === "GET") {
      return { status: 200, body: { ok: true, running: this.running } };
    }
    if (path === "/api/decisions" && method === "GET") {
      return { status: 200, body: { decisions: listDecisions(this.db) } };
    }
    if (path === "/api/learning" && method === "GET") return this.learning();
    if (path === "/api/learning/constraint" && method === "POST") {
      const id = String(body.id ?? "");
      const status = String(body.status ?? "");
      if (status !== "confirmed" && status !== "rejected") {
        return { status: 400, body: { error: "status must be confirmed or rejected" } };
      }
      if (!setConstraintStatus(this.db, id, status)) {
        return { status: 404, body: { error: `no constraint "${id}"` } };
      }
      return { status: 200, body: { ok: true } };
    }
    if (path === "/api/feedback" && method === "POST") return this.feedback(body);
    if (path === "/api/undo" && method === "POST") return this.undo(body);
    if (path === "/api/field" && method === "POST") return this.field(body);
    if (path === "/api/market" && method === "POST") return this.market(body);
    if (path === "/api/interests" && method === "POST") return this.interests(body);
    if (path === "/api/regions" && method === "POST") return this.regions(body);
    if (path === "/api/remote-abroad" && method === "POST") return this.remoteAbroad(body);
    if (path === "/api/discover" && method === "POST") return this.discover(body);
    // The shared snapshot lives in the Worker's cache; the local-first site has
    // no other visitor to share with, so it answers empty and accepts a no-op.
    if (path === "/api/companies" && method === "GET") {
      // The local site has no shared index; the deployed Worker serves one.
      return { status: 200, body: { payload: null, signature: null } };
    }
    if (path === "/api/companies/sync" && method === "POST") {
      return this.syncCompanies();
    }
    if (path === "/api/settings" && method === "GET") {
      return { status: 200, body: settingsView(loadSettings()) };
    }
    if (path === "/api/settings" && method === "POST") {
      const current = loadSettings();
      const incoming = body as Settings;
      const next: Settings = { ...current, ...incoming };
      // Changing the provider without a new key would pair the old key with a
      // new provider; drop it and let the page ask for one.
      if (incoming.provider && incoming.provider !== current.provider && !incoming.llmKey) {
        delete next.llmKey;
      }
      saveSettings(next);
      return { status: 200, body: settingsView(next) };
    }

    return { status: 404, body: { error: "not found" } };
  }

  /** A zip of the database and the YAML config; keys are deliberately absent. */
  exportBundle(): Uint8Array {
    const files: Record<string, Uint8Array> = {
      "jobs.db": this.adapter.exportDatabase(this.db),
      "README.txt": strToU8(
        "JobJade local data. Import this file in Settings to restore it.\n" +
          "API keys are not included; enter them again after importing.\n",
      ),
    };
    for (const name of ["profile.yaml", "market.yaml", "tracks.yaml"]) {
      const path = join(configDir(), name);
      if (existsSync(path)) files[name] = strToU8(readFileSync(path, "utf8") as string);
    }
    return zipSync(files);
  }

  /**
   * Fetches the signed company index, verifies it against the compiled public
   * key, and imports it. A missing key, a bad signature or an old Worker answer
   * leaves the directory untouched; the caller then scans as before.
   */
  private async syncCompanies(): Promise<ApiResponse> {
    refreshMarket();
    try {
      const market = loadMarket().country;
      setActiveMarket(market);
      let body: { payload?: unknown; signature?: unknown };
      if (this.adapter.fetchIndex) {
        body = (await this.adapter.fetchIndex(market)) ?? {};
      } else {
        const response = await fetch(
          `/api/companies?market=${encodeURIComponent(market)}`,
          { headers: { accept: "application/json" } },
        );
        if (!response.ok) return { status: 200, body: { boards: 0, reason: "no index" } };
        body = (await response.json()) as { payload?: unknown; signature?: unknown };
      }
      if (typeof body.payload !== "string" || typeof body.signature !== "string") {
        return { status: 200, body: { boards: 0, reason: "no index" } };
      }
      const index = await verifyIndex(body.payload, body.signature, INDEX_PUBLIC_KEY, {
        market,
        maxAgeMs: MAX_INDEX_AGE_MS,
      });
      upsertBoards(this.db, index.boards);
      setMeta(this.db, "index.at", index.builtAt);
      return { status: 200, body: { boards: index.boards.length, builtAt: index.builtAt } };
    } catch (error) {
      await this.capture(error, "sync-companies", undefined, getActiveMarket());
      return { status: 200, body: { boards: 0, reason: (error as Error).message } };
    }
  }

  async importBundle(
    bytes: Uint8Array,
    adapter: ApiBackendAdapter = this.adapter,
  ): Promise<ApiResponse> {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    if (bytes.length > MAX_IMPORT_BYTES) {
      return { status: 413, body: { error: "that export file is too large" } };
    }
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipBounded(
        bytes,
        new Set(["jobs.db", "profile.yaml", "market.yaml", "tracks.yaml"]),
        { maxEntries: MAX_ARCHIVE_ENTRIES, maxUncompressedBytes: MAX_IMPORT_UNCOMPRESSED_BYTES },
      );
    } catch {
      return { status: 400, body: { error: "that file is not a JobJade export" } };
    }
    const database = entries["jobs.db"];
    if (!database) return { status: 400, body: { error: "the export has no jobs.db" } };

    const names = ["profile.yaml", "market.yaml", "tracks.yaml"] as const;
    const cleared = ["run-plan.json", "settings.json"] as const;
    const previousConfig = new Map<string, string | undefined>();
    for (const name of [...names, ...cleared]) {
      const path = join(configDir(), name);
      previousConfig.set(path, existsSync(path) ? String(readFileSync(path, "utf8")) : undefined);
    }

    let closed = false;
    let configTouched = false;
    let dbTouched = false;
    let previousDb: Uint8Array | null = null;
    try {
      this.db.close();
      closed = true;
      previousDb = await adapter.readDatabase();

      configTouched = true;
      for (const name of names) {
        const entry = entries[name];
        if (entry) writeFileSync(join(configDir(), name), strFromU8(entry));
      }
      // A backup does not contain settings or a run plan; importing replaces
      // the browser state instead of inheriting stale keys or a stale plan.
      for (const name of cleared) rmSync(join(configDir(), name), { force: true });
      await adapter.flushFs();

      dbTouched = true;
      await adapter.writeDatabase(database);
      this.db = open();
      closed = false;
      // Clear settings-managed env values in every adapter. In owner mode
      // applyOwnerMode has already released LLM_MODEL, so its proxy and model
      // stay intact.
      applySettings({});
      return { status: 200, body: { ok: true } };
    } catch {
      let rollbackFailed = false;
      if (configTouched) {
        for (const [path, previous] of previousConfig) {
          if (previous === undefined) rmSync(path, { force: true });
          else writeFileSync(path, previous);
        }
        await adapter.flushFs().catch(() => {
          rollbackFailed = true;
        });
      }
      if (dbTouched) {
        try {
          await adapter.writeDatabase(previousDb);
        } catch {
          rollbackFailed = true;
        }
      }
      if (closed) {
        try {
          this.db = open();
          closed = false;
        } catch {
          rollbackFailed = true;
        }
      }
      return {
        status: 500,
        body: {
          error: rollbackFailed
            ? "import failed and rollback could not be confirmed; reload before continuing"
            : "import failed; existing data kept",
        },
      };
    }
  }

  async uploadCv(
    name: string,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<ApiResponse> {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    const stop = () => {
      if (signal?.aborted) throw new DOMException("stopped by the user", "AbortError");
    };
    const isStop = (error: unknown) =>
      (error as Error).name === "AbortError" || (error as Error).message === "stopped";
    const safe = safeCvFilename(name);
    if (!safe) return { status: 400, body: { error: `unsupported CV filename; ${CV_FORMAT_HINT}` } };
    if (bytes.length > MAX_CV_BYTES) return { status: 413, body: { error: `CV files are limited to ${CV_SIZE_MB} MB` } };
    const ext = safe.ext;
    if (!bytes.length) return { status: 400, body: { error: "the file is empty" } };

    const temp = join(tmpdir(), `jobjade-cv-${Date.now()}${ext}`);
    writeFileSync(temp, bytes);
    try {
      const text = await readCv(temp);
      const extracted = await extractProfile(text, signal);
      const target = profilePath();
      const existed = existsSync(target);
      const generated = parse(
        renderProfileYaml(extracted, safe.name, today()),
      ) as Record<string, unknown>;

      // A CV cannot express preferences; keep what the user already chose.
      if (existed) {
        const previous = parse(readFileSync(target, "utf8")) as Record<string, unknown>;
        for (const key of [
            "locations",
            "comp_floor",
            "interests",
            "authorization_must_pass",
            "field",
            "also_fields",
          ]) {
          if (previous[key] !== undefined) generated[key] = previous[key];
        }
      }

      // The plan is not built here. It is the run's first step, and building it
      // twice made an upload wait for three model calls instead of one.
      stop();
      const header =
        `# Generated by JobJade from ${safe.name} on ${today()}.\n` +
        "# Preferences (field, locations, comp_floor, interests) are preserved across uploads.\n";
      writeProfile(header + stringify(generated, { lineWidth: 0 }), { force: true });

      return {
        status: 200,
        body: {
          profile: {
            name: extracted.name,
            headline: extracted.headline ?? "",
            years: extracted.experience.total_years,
            managementYears: extracted.experience.management_years,
            domains: extracted.domains,
            stack: extracted.stack.slice(0, 12),
          },
          characters: text.length,
        },
      };
    } catch (error) {
      if (isStop(error)) return { status: 499, body: { error: "stopped" } };
      return { status: 400, body: { error: (error as Error).message } };
    } finally {
      rmSync(temp, { force: true });
    }
  }

  /** The run in flight, so a cancel message can stop it between stages. */
  private active: AbortController | null = null;

  cancel(): void {
    this.active?.abort(new DOMException("stopped by the user", "AbortError"));
  }

  async run(
    url: string,
    emit: (event: "log" | "done" | "progress" | "stage" | "batch" | "companies", data: unknown) => void,
  ): Promise<void> {
    if (this.running) {
      emit("done", { code: 1, summary: null, error: "a run is already in progress" });
      return;
    }
    this.running = true;
    this.active = new AbortController();
    setLogSink((text) => emit("log", { text: text + "\n" }));
    setWarnSink((text) => emit("log", { text: text + "\n" }));

    const parsed = new URL(url, "http://local");
    const action = parsed.searchParams.get("action") ?? "";
    const market = refreshMarket();

    try {
      if (!isRunAction(action)) {
        emit("done", { code: 1, summary: null, error: `unknown action "${action}"` });
        return;
      }
      if (action === "scan") {
        const result = await runScan(this.db, {
          options: withEnvTuning({
            ...defaultOptions("scan"),
            signal: this.active?.signal,
          }),
          events: {
            progress: (value) => emit("progress", value),
            stage: (name) => emit("stage", { name }),
            companies: (value) => emit("companies", value),
          },
        });
        emit("done", {
          code: 0,
          summary: runSummary({
            added: result.added,
            matchedRoles: result.matchedRoles,
            seconds: result.seconds,
          }),
        });
        return;
      }
      if (action === "follow") {
        // The early search: existing companies first, then each batch the
        // sweep finds, collected and scored while the sweep keeps running.
        const result = await runFollow(this.db, {
          options: withEnvTuning({
            ...defaultOptions("follow"),
            signal: this.active?.signal,
          }),
          events: {
            progress: (value) => emit("progress", value),
            stage: (name) => emit("stage", { name }),
            batch: (value) => emit("batch", value),
            companies: (value) => emit("companies", value),
          },
        });
        const failure =
          result.errors.length > 0 && result.collected === 0
            ? `Could not read job boards: ${result.errors[0].message}`
            : result.failed > 0 && result.scored === 0 && result.collected > 0
              ? `Could not score postings: ${result.failure ?? "the model returned no scores"}`
              : null;
        emit("done", {
          code: failure ? 1 : 0,
          ...(failure ? { error: failure } : {}),
          summary: runSummary({
            collected: result.collected,
            inserted: result.inserted,
            scored: result.scored,
            failed: result.failed,
            added: result.added,
            errors: result.errors.length,
            seconds: result.seconds,
          }),
        });
        return;
      }

      if (action === "run") {
        // A search collects from the directory it has; discovery and the
        // directory probe belong to the scan actions.
        const result = await runAll(this.db, {
          options: withEnvTuning({
            ...defaultOptions("search"),
            signal: this.active?.signal,
            companyList: false,
            scoreNew: parsed.searchParams.get("newOnly") === "1",
            backup: false,
          }),
          events: {
            progress: (value) => emit("progress", value),
            stage: (name) => emit("stage", { name }),
            batch: (value) => emit("batch", value),
            companies: (value) => emit("companies", value),
          },
        });
        const failure =
          result.errors.length > 0 && result.collected === 0
            ? `Could not read job boards: ${result.errors[0].message}`
            : result.failed > 0 && result.scored === 0 && result.eligible > 0
              ? `Could not score postings: ${result.failure ?? "the model returned no scores"}`
              : null;
        emit("done", {
          code: failure ? 1 : 0,
          ...(failure ? { error: failure } : {}),
          summary: runSummary({
            collected: result.collected,
            inserted: result.inserted,
            evaluated: result.evaluated,
            eligible: result.eligible,
            scored: result.scored,
            failed: result.failed,
            matches: result.matches,
            errors: result.errors.length,
            seconds: result.seconds,
            sources: result.sources,
          }),
        });
        return;
      }

    } catch (error) {
      // A stop is not a failure: the page distinguishes the two.
      const cancelled = this.active?.signal.aborted === true;
      const message = cancelled ? "cancelled" : (error as Error).message;
      if (!cancelled) {
        await this.capture(
          error,
          `run:${action}`,
          parsed.pathname,
          market ?? getActiveMarket(),
        );
      }
      emit("log", { text: `run ${cancelled ? "stopped" : "failed"}: ${message}\n` });
      emit("done", { code: 1, summary: null, error: message });
    } finally {
      this.running = false;
      this.active = null;
      setLogSink(null);
      setWarnSink(null);
    }
  }

  private state(): ApiResponse {
    refreshMarket();
    let profile: ProfileSummary | null = null;
    let profileError: string | null = null;
    let configError: string | null = null;
    const noteConfigError = (error: unknown) => {
      if (!configError) configError = (error as Error).message || String(error);
      void this.capture(error, "state-config", undefined, getActiveMarket());
    };
    let fields: ReturnType<typeof fieldsWithTracks> = [];
    try {
      fields = fieldsWithTracks(loadTracks());
    } catch (error) {
      noteConfigError(error);
    }
    try {
      const p = loadProfile();
      const planned = plannedProfile(p);
      const tracks = planned.tracks.filter((track) => track.enabled);
      profile = {
        name: p.name ?? "",
        cvFile: p.cv_file ?? null,
        field: p.field ?? "it",
        alsoFields: p.also_fields ?? [],
        headline: p.headline ?? "",
        years: p.experience.total_years,
        managementYears: p.experience.management_years,
        stack: p.stack.length,
        domains: p.domains.length,
        compFloor: p.comp_floor ?? null,
        locations: p.locations.allowed.length + p.locations.regions.length,
        tracks: tracks.map((track) => ({ key: track.key, label: track.label })),
      };
    } catch (error) {
      profileError = (error as Error).message;
    }

    let market: MarketSummary | null = null;
    let regions: string[] = [];
    let remoteAbroad = false;
    try {
      const m = loadMarket();
      setActiveMarket(m.country);
      market = {
        country: m.country,
        currency: m.currency,
        period: m.comp_period,
        regions: Object.keys(m.location_regions ?? {}),
        groups: m.location_groups ?? {},
        labels: m.location_labels ?? {},
      };
      try {
        const profileLocations = loadProfile();
        regions = selectedRegions(profileLocations, m);
        remoteAbroad = Boolean(profileLocations.locations.remote_abroad_ok);
      } catch {
        regions = [];
        remoteAbroad = false;
      }
    } catch (error) {
      noteConfigError(error);
      market = null;
      try {
        const profileLocations = loadProfile();
        regions = profileLocations.locations.regions ?? [];
        remoteAbroad = Boolean(profileLocations.locations.remote_abroad_ok);
      } catch {
        regions = [];
        remoteAbroad = false;
      }
    }

    const payload = {
      configDir: configDir(),
      llm: { configured: Boolean(provider()), model: env("LLM_MODEL") ?? null },
      profile,
      profileError,
      configError,
      market,
      regions,
      remoteAbroad,
      interests: (() => {
        try {
          return loadProfile().interests ?? [];
        } catch {
          return [];
        }
      })(),
      stats: stats(this.db),
      rejects: rejectSummary(this.db, 5),
      rejectSamples: rejectTitles(this.db, "title_not_in_track"),
      planError: getMeta(this.db, "plan.error") ?? null,
      plan: (() => {
        const plan = loadPlan();
        return plan
          ? {
              field: plan.field.label,
              tracks: plan.tracks.map((track) => ({ key: track.key, label: track.label })),
              exclusions: plan.field.excludeTitles,
            }
          : null;
      })(),
      activeTracks: (() => {
        try {
          return plannedProfile(loadProfile()).tracks.map((track) => track.key);
        } catch {
          return [];
        }
      })(),
      trackTerms: (() => {
        try {
          return plannedProfile(loadProfile()).tracks.map((track) => ({
            key: track.key,
            include: track.title_include,
          }));
        } catch {
          return [];
        }
      })(),
      tracksDebug: (() => {
        try {
          const doc = parse(readFileSync(join(configDir(), "tracks.yaml"), "utf8")) as {
            version?: number;
            tracks?: Record<string, { title_include?: string[]; enabled?: boolean }>;
          };
          return {
            version: Number(doc.version ?? 1),
            tracks: Object.entries(doc.tracks ?? {}).map(([key, track]) => ({
              key,
              includes: (track.title_include ?? []).length,
              enabled: track.enabled !== false,
            })),
          };
        } catch {
          return null;
        }
      })(),
      fields,
      boards: listBoards(this.db).length,
      lastScan: getMeta(this.db, "scan.at") ?? null,
      platforms: new Set(listBoards(this.db).map((board) => board.ats)).size,
      sources: (() => {
        try {
          return enabledSources(loadMarket());
        } catch (error) {
          noteConfigError(error);
          return [];
        }
      })(),
      markets: availableMarkets(),
      running: this.running,
    } satisfies StateResponse;
    return { status: 200, body: payload };
  }

  private jobs(url: URL): ApiResponse {
    // A score of 0 is the model's "not for this candidate"; it is stored but
    // never listed. Bands and search narrow the list; search covers the whole
    // database, not only the page.
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const min = Number(url.searchParams.get("min") ?? 1);
    const threshold = Number.isFinite(min) ? Math.min(100, Math.max(1, min)) : 1;
    const query = String(url.searchParams.get("q") ?? "").trim().slice(0, 80);
    const remote = url.searchParams.get("remote") === "1";
    const eligible = marketEligibility();
    const payload = {
      jobs: topScored(this.db, {
        minScore: threshold,
        limit: Number.isFinite(limit) ? Math.min(500, Math.max(1, limit)) : 100,
        query,
        remote,
        ...(eligible ? { eligible } : {}),
      }),
      total: countScored(this.db, threshold, query, remote, eligible),
      postings: stats(this.db).active,
    } satisfies JobsResponse;
    return { status: 200, body: payload };
  }

  private learning(): ApiResponse {
    let profile;
    try {
      profile = loadProfile();
    } catch {
      profile = undefined;
    }
    const planned = profile ? plannedProfile(profile) : null;
    const learning = buildLearning(
      this.db,
      planned?.profile,
      planned?.tracks,
    );
    const pairs = shadowPairs(this.db, LEARNING_VERSION);
    const labels = listDecisions(this.db);
    const compared = pairs.length
      ? shadowStats(
          pairs.map((pair) => ({
            ...pair,
            label: labels.find((label) => label.jobId === pair.jobId)?.label,
          })),
        )
      : undefined;

    return {
      status: 200,
      body: {
        applied: learning.applied,
        skipped: learning.skipped,
        enoughLabels: learning.enoughLabels,
        tracks: learning.trackCalibration,
        suggestedMinScore: learning.suggestedMinScore ?? null,
        preferences: learning.preferences,
        constraints: listConstraints(this.db).map((constraint) => ({
          id: constraint.id,
          kind: constraint.kind,
          value: constraint.value ?? null,
          note: constraint.note,
          status: constraint.status,
          text: describeConstraint(constraint.kind as ConstraintKind, constraint.value),
        })),
        shadow: compared
          ? {
              n: compared.n,
              labelled: compared.labelled,
              meanDelta: compared.meanDelta,
              agreement: compared.agreement,
              needed: compared.needed,
              solidAt: compared.solidAt,
              comparison: compared.comparison
                ? {
                    aucLearned: compared.comparison.aucLearned ?? null,
                    aucBaseline: compared.comparison.aucBaseline ?? null,
                    interval: compared.comparison.aucCi ?? null,
                    precision: compared.comparison.precision ?? null,
                  }
                : null,
            }
          : null,
      },
    };
  }

  private feedback(body: Body): ApiResponse {
    const id = String(body.jobId ?? "");
    const label = String(body.label ?? "");
    if (!isStage(label)) {
      return { status: 400, body: { error: `label must be one of: ${STAGES.join(", ")}` } };
    }
    const job = getJob(this.db, id) ?? findJobByPrefix(this.db, id);
    if (!job) return { status: 404, body: { error: `no posting for id "${id}"` } };

    const note = body.note ? String(body.note).trim() : "";
    recordDecision(this.db, job.id, label, note || undefined);
    const proposed = note
      ? proposeConstraints(
          this.db,
          classifyNote(note).map((part) => ({
            kind: part.kind,
            value: part.value,
            note,
            jobId: job.id,
          })),
        )
      : 0;

    return {
      status: 200,
      body: { ok: true, job: { id: job.id, title: job.title, company: job.company }, proposed },
    };
  }

  private undo(body: Body): ApiResponse {
    if (body.all === true) {
      return { status: 200, body: { ok: true, cleared: clearAllDecisions(this.db) } };
    }
    const id = String(body.jobId ?? "");
    if (!id) return { status: 400, body: { error: "jobId is required" } };
    clearDecision(this.db, id);
    return { status: 200, body: { ok: true } };
  }

  private field(body: Body): ApiResponse {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    const field = String(body.field ?? "");
    const also = Array.isArray(body.also) ? body.also.map(String) : [];
    const invalid = invalidFieldSelection(field, also);
    if (invalid) return { status: 400, body: { error: invalid } };

    const target = profilePath();
    if (!existsSync(target)) return { status: 400, body: { error: "add your CV first" } };
    const current = parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    current.field = field;
    if (also.length) current.also_fields = also;
    else delete current.also_fields;
    writeFileSync(target, stringify(current, { lineWidth: 0 }), "utf8");
    return { status: 200, body: { field, also } };
  }

  private market(body: Body): ApiResponse {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    const code = String(body.market ?? "");
    if (!/^[a-z]{2}$/.test(code)) {
      return { status: 400, body: { error: "market must be a two-letter code" } };
    }
    const source = join(templatesDir(), `market.${code}.yaml`);
    if (!existsSync(source)) {
      return { status: 400, body: { error: `unknown market "${code}"` } };
    }
    copyFileSync(source, join(configDir(), "market.yaml"));
    const market = loadMarket();
    setActiveMarket(market.country);
    return {
      status: 200,
      body: { market: { country: market.country, currency: market.currency, period: market.comp_period } },
    };
  }

  private regions(body: Body): ApiResponse {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    let regions: string[];
    try {
      regions = selectedRegionKeys(
        Array.isArray(body.regions) ? body.regions : [],
        loadMarket(),
      );
    } catch {
      return { status: 400, body: { error: "market config is unavailable" } };
    }
    const target = profilePath();
    if (!existsSync(target)) return { status: 400, body: { error: "add your CV first" } };
    const current = parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    const rawLocations =
      current.locations && typeof current.locations === "object"
        ? (current.locations as Record<string, unknown>)
        : {};
    current.locations = { ...rawLocations, regions };
    writeFileSync(target, stringify(current, { lineWidth: 0 }), "utf8");
    return { status: 200, body: { regions } };
  }

  private remoteAbroad(body: Body): ApiResponse {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    if (typeof body.remoteAbroad !== "boolean") {
      return { status: 400, body: { error: "remoteAbroad must be a boolean" } };
    }
    const target = profilePath();
    if (!existsSync(target)) return { status: 400, body: { error: "add your CV first" } };
    const current = parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    const rawLocations =
      current.locations && typeof current.locations === "object"
        ? (current.locations as Record<string, unknown>)
        : {};
    current.locations = { ...rawLocations, remote_abroad_ok: body.remoteAbroad };
    writeFileSync(target, stringify(current, { lineWidth: 0 }), "utf8");
    return { status: 200, body: { remoteAbroad: body.remoteAbroad } };
  }

  private interests(body: Body): ApiResponse {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    const raw = Array.isArray(body.interests)
      ? body.interests
      : String(body.interests ?? "").split(",");
    const interests = raw
      .map((value) => String(value).trim())
      .filter(Boolean)
      .map((value) => value.slice(0, 60))
      .slice(0, 10);

    const target = profilePath();
    if (!existsSync(target)) return { status: 400, body: { error: "add your CV first" } };
    const current = parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    current.interests = interests;
    writeFileSync(target, stringify(current, { lineWidth: 0 }), "utf8");
    return { status: 200, body: { interests } };
  }

  private async discover(body: Body): Promise<ApiResponse> {
    const url = String(body.url ?? "").trim();
    const name = body.name ? String(body.name).trim() : undefined;
    if (!/^https?:\/\//i.test(url)) {
      return { status: 400, body: { error: "a careers page URL is required" } };
    }
    try {
      const found = await detect(url, name);
      const ident = found.company.slug ?? found.company.uid!;
      const existing = listBoards(this.db, false).find(
        (board) => board.ats === found.company.source && board.ident === ident,
      );
      upsertBoards(this.db, [
        {
          ats: found.company.source,
          ident,
          token: found.company.token,
          name: existing?.name ?? found.company.name,
        },
      ]);
      return {
        status: 200,
        body: {
          company: { name: found.company.name, source: found.company.source },
          boards: listBoards(this.db).length,
          note: found.note ?? null,
        },
      };
    } catch (error) {
      return { status: 400, body: { error: (error as Error).message } };
    }
  }
}
