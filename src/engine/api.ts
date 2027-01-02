import { CV_FORMAT_HINT, CV_SIZE_MB, MAX_ARCHIVE_ENTRIES, MAX_CV_BYTES, MAX_IMPORT_BYTES, MAX_IMPORT_UNCOMPRESSED_BYTES, safeCvFilename } from "../shared/upload.ts";
import { unzipBounded } from "./profile/archive.ts";
import { join } from "node:path";
import {
  copyFileSync,
  existsSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { strFromU8, strToU8, zipSync } from "fflate";
import {
  countScored,
  findJobByPrefix,
  getJob,
  isStage,
  listBoards,
  listConstraints,
  listDecisions,
  listDecisionsForSearch,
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
  type Db,
  getMeta,
} from "../storage/db.ts";
import {
  invalidFieldSelection,
  fieldsWithTracks,
  loadMarket,
  loadProfile,
  loadTracks,
  loadTracksDebug,
} from "./config.ts";
import {
  marketEligibility,
  selectedRegionKeys,
  selectedRegions,
} from "./filter/location.ts";
import { availableMarketOptions, availableMarkets, initConfig } from "./setup.ts";
import { loadPlan, plannedProfile } from "./plan.ts";
import { getActiveMarket, setActiveMarket } from "../shared/market.ts";
import { captureSentryError } from "../shared/sentry.ts";
import type {
  DiscoverResponse,
  JobsResponse,
  MarketSummary,
  OkResponse,
  ProfileSummary,
  RunEmitter,
  StateResponse,
  SyncResponse,
} from "../shared/api.ts";
import { isRunAction } from "../shared/api-routes.ts";
import { normalizeInterests } from "../shared/profile.ts";
import { normalizeMinDisplayScore } from "../shared/score.ts";
import { normalizeDecisionQuery, normalizeJobQuery } from "../shared/search.ts";
import { addCompanyFromUrl } from "./discover-add.ts";
import {
  CONFIG_BUNDLE_FILES,
  CONFIG_CLEAR_FILES,
  readConfigText,
  removeConfigFiles,
  restoreConfigFiles,
  snapshotConfigFiles,
  writeConfigText,
} from "./config-files.ts";
import { buildLearning, LEARNING_VERSION } from "./learn.ts";
import { classifyNote, describeConstraint, type ConstraintKind } from "./notes.ts";
import { shadowStats } from "./report.ts";
import { runAll, runFollow, runScan } from "./pipeline.ts";
import { runSummary } from "./run/summary.ts";
import { clearAllDecisions, clearDecision } from "./decisions.ts";
import { searchDecisions } from "./decision-search.ts";
import { enabledSources } from "./ingest/index.ts";
import { collectionFreshness, collectionPolicyFor } from "./collection-policy.ts";
import { defaultOptions } from "./run/types.ts";
import { INDEX_PUBLIC_KEY } from "../index/public-key.ts";
import { fetchPublishedIndex, syncSignedIndex } from "./index-sync.ts";
import { withEnvTuning } from "./run/tuning.ts";
import { provider } from "./score/llm.ts";
import { extractProfile, readCv } from "./profile/extract.ts";
import {
  setProfileField,
  setProfileInterests,
  setProfileRegions,
  setProfileRemoteAbroad,
  writeUploadedProfile,
} from "./profile/write.ts";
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
  /** Override the compiled index verification key (for tests/embedders). */
  indexPublicKey?: string;
}

/** Wire summary for a loaded market; state and market switches share one shape. */
function marketSummary(m: ReturnType<typeof loadMarket>): MarketSummary {
  return {
    country: m.country,
    currency: m.currency,
    period: m.comp_period,
    regions: Object.keys(m.location_regions ?? {}),
    groups: m.location_groups ?? {},
    labels: m.location_labels ?? {},
  };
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
  private readonly indexPublicKey?: string;

  constructor(options: ApiBackendOptions) {
    this.adapter = options.adapter;
    this.applyStoredSettings = options.applyStoredSettings === true;
    this.indexPublicKey = options.indexPublicKey;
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
      const query = normalizeDecisionQuery(String(parsed.searchParams.get("q") ?? ""));
      return {
        status: 200,
        body: {
          decisions: query
            ? searchDecisions(listDecisionsForSearch(this.db), query)
            : listDecisions(this.db),
        },
      };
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
    for (const name of CONFIG_BUNDLE_FILES) {
      const text = readConfigText(name);
      if (text !== null) files[name] = strToU8(text);
    }
    return zipSync(files);
  }

  /**
   * Fetches the signed company index, verifies it against the compiled public
   * key, and merges newer boards. A missing key, a bad signature, the same
   * snapshot or an old Worker answer leaves the local directory untouched.
   */
  private async syncCompanies(): Promise<ApiResponse> {
    refreshMarket();
    try {
      const market = loadMarket().country;
      setActiveMarket(market);
      const adapterFetchIndex = this.adapter.fetchIndex;
      const fetchIndex = adapterFetchIndex
        ? () => adapterFetchIndex(market)
        : () => fetchPublishedIndex(market);
      const result = await syncSignedIndex(this.db, {
        market,
        publicKey: this.indexPublicKey ?? env("INDEX_PUBLIC_KEY") ?? INDEX_PUBLIC_KEY,
        fetchIndex,
      });
      return { status: 200, body: result };
    } catch (error) {
      await this.capture(error, "sync-companies", undefined, getActiveMarket());
      return {
        status: 200,
        body: {
          boards: listBoards(this.db).length,
          reason: (error as Error).message,
          code: "error",
        },
      };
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
        new Set(["jobs.db", ...CONFIG_BUNDLE_FILES]),
        { maxEntries: MAX_ARCHIVE_ENTRIES, maxUncompressedBytes: MAX_IMPORT_UNCOMPRESSED_BYTES },
      );
    } catch {
      return { status: 400, body: { error: "that file is not a JobJade export" } };
    }
    const database = entries["jobs.db"];
    if (!database) return { status: 400, body: { error: "the export has no jobs.db" } };

    const previousConfig = snapshotConfigFiles([...CONFIG_BUNDLE_FILES, ...CONFIG_CLEAR_FILES]);

    let closed = false;
    let configTouched = false;
    let dbTouched = false;
    let previousDb: Uint8Array | null = null;
    try {
      this.db.close();
      closed = true;
      previousDb = await adapter.readDatabase();

      configTouched = true;
      for (const name of CONFIG_BUNDLE_FILES) {
        const entry = entries[name];
        if (entry) writeConfigText(name, strFromU8(entry));
      }
      // A backup does not contain settings or a run plan; importing replaces
      // the browser state instead of inheriting stale keys or a stale plan.
      removeConfigFiles(CONFIG_CLEAR_FILES);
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
        restoreConfigFiles(previousConfig);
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
      // The plan is not built here. It is the run's first step, and building it
      // twice made an upload wait for three model calls instead of one.
      stop();
      writeUploadedProfile(extracted, { source: safe.name, date: today() });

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

  async run(url: string, emit: RunEmitter): Promise<void> {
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
            boardsAttempted: result.boardsAttempted,
            boardsSucceeded: result.boardsSucceeded,
            boardsFailed: result.boardsFailed,
            remainingBoards: result.remainingBoards,
            partial: result.partial,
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
            boardsAttempted: result.boardsAttempted,
            boardsSucceeded: result.boardsSucceeded,
            boardsFailed: result.boardsFailed,
            remainingBoards: result.remainingBoards,
            partial: result.partial,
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
    let collection = {
      stale: 0,
      neverCollected: 0,
      failed: 0,
      due: 0,
      lastSuccessAt: null as string | null,
    };
    const collectionTuning = withEnvTuning(defaultOptions("search"));
    try {
      const m = loadMarket();
      setActiveMarket(m.country);
      market = marketSummary(m);
      try {
        collection = collectionFreshness(
          this.db,
          collectionPolicyFor(m, {
            staleAfterMs: collectionTuning.collectionStaleMs,
            retryAfterMs: collectionTuning.collectionRetryMs,
          }),
        );
      } catch (error) {
        noteConfigError(error);
      }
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
      tracksDebug: loadTracksDebug(),
      fields,
      boards: listBoards(this.db).length,
      staleBoards: collection.stale,
      neverCollected: collection.neverCollected,
      failedBoards: collection.failed,
      dueBoards: collection.due,
      lastCollectionAt: collection.lastSuccessAt,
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
      markets: availableMarketOptions(),
      running: this.running,
    } satisfies StateResponse;
    return { status: 200, body: payload };
  }

  private jobs(url: URL): ApiResponse {
    // Scores below 20 are stored for diagnostics but never listed. Bands and
    // search narrow the list; search covers the whole database, not only the
    // page.
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const threshold = normalizeMinDisplayScore(url.searchParams.get("min"));
    const query = normalizeJobQuery(String(url.searchParams.get("q") ?? ""));
    const remote = url.searchParams.get("remote") === "1";
    const hybrid = url.searchParams.get("hybrid") === "1";
    const eligible = marketEligibility();
    const payload = {
      jobs: topScored(this.db, {
        minScore: threshold,
        limit: Number.isFinite(limit) ? Math.min(500, Math.max(1, limit)) : 100,
        query,
        remote,
        hybrid,
        eligible,
      }),
      total: countScored(this.db, threshold, { query, remote, hybrid, eligible }),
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

    if (!setProfileField(field, also)) {
      return { status: 400, body: { error: "add your CV first" } };
    }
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
    return { status: 200, body: { market: marketSummary(market) } };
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
    if (!setProfileRegions(regions)) {
      return { status: 400, body: { error: "add your CV first" } };
    }
    return { status: 200, body: { regions } };
  }

  private remoteAbroad(body: Body): ApiResponse {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    if (typeof body.remoteAbroad !== "boolean") {
      return { status: 400, body: { error: "remoteAbroad must be a boolean" } };
    }
    if (!setProfileRemoteAbroad(body.remoteAbroad)) {
      return { status: 400, body: { error: "add your CV first" } };
    }
    return { status: 200, body: { remoteAbroad: body.remoteAbroad } };
  }

  private interests(body: Body): ApiResponse {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    if (
      !Array.isArray(body.interests) ||
      !body.interests.every((value) => typeof value === "string")
    ) {
      return { status: 400, body: { error: "interests must be a list of strings" } };
    }
    const interests = normalizeInterests(body.interests);

    if (!setProfileInterests(interests)) {
      return { status: 400, body: { error: "add your CV first" } };
    }
    return { status: 200, body: { interests } };
  }

  private async discover(body: Body): Promise<ApiResponse> {
    if (this.running) return { status: 409, body: { error: "a run is in progress" } };
    const url = String(body.url ?? "").trim();
    const name = body.name ? String(body.name).trim() : undefined;
    if (!/^https?:\/\//i.test(url)) {
      return { status: 400, body: { error: "a careers page URL is required" } };
    }
    try {
      const result = await addCompanyFromUrl(this.db, url, name);
      return { status: 200, body: result satisfies DiscoverResponse };
    } catch (error) {
      return { status: 400, body: { error: (error as Error).message } };
    }
  }
}
