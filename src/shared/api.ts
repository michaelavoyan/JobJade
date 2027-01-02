/**
 * DTOs shared by the server and the React page.
 *
 * These describe wire shapes, not domain behaviour. The server annotates the
 * payloads it builds with them, so a route that drifts fails the typecheck
 * instead of surprising the page.
 */

import type { LlmProvider } from "./providers.ts";
import type { MarketOption } from "./market-options.ts";

export const STAGES = [
  "shortlisted",
  "applied",
  "screening",
  "interview",
  "offer",
  "rejected",
  "skipped",
] as const;

export type Stage = (typeof STAGES)[number];

export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

/** Shared domain shapes used by the engine, storage, wire API and page. */
export type Period = "month" | "year" | "hour" | "day";
export type Lang = "he" | "en" | "mixed" | "und";

export interface Comp {
  amount?: number;
  currency?: string;
  period?: Period;
  raw?: string;
}

export interface Job {
  id: string;
  source: string;
  company: string;
  title: string;
  url: string;
  /** Canonical city names, empty when unknown. */
  locations: string[];
  remote: boolean;
  /** Hybrid work arrangement (some days on-site). */
  hybrid: boolean;
  description: string;
  postedAt?: string;
  comp?: Comp;
  lang: Lang;
  country: string;
}

export interface ScoredJob extends Job {
  track: string;
  score: number;
  reasons: string[];
  flags: string[];
}

/** Kept as an alias for the profile summary's salary floor. */
export type CompFloor = Comp;

export interface ProfileSummary {
  name: string;
  cvFile: string | null;
  field: string;
  /** Adjacent fields searched with the primary one. */
  alsoFields: string[];
  headline: string;
  years: number;
  managementYears: number;
  stack: number;
  domains: number;
  compFloor: CompFloor | null;
  locations: number;
  tracks: { key: string; label: string }[];
}

export interface MarketSummary {
  country: string;
  currency: string;
  period: string;
  /** Configured area keys for the optional location filter, in display order. */
  regions: string[];
  /** Optional grouping of area keys for a sub-category picker (e.g. US Census
   *  region -> state keys). Empty when the market uses a flat area list. */
  groups: Record<string, string[]>;
  /** Display labels for group and area keys from the active market config. */
  labels: Record<string, string>;
}

export interface Stats {
  jobs: number;
  active: number;
  scored: number;
  decisions: number;
  rejects: number;
}

export interface RejectCount {
  reason: string;
  n: number;
}

export interface FieldInfo {
  id: string;
  label: string;
}

export interface TracksDebugInfo {
  version: number;
  tracks: { key: string; includes: number; enabled: boolean }[];
}

export interface StateResponse {
  configDir: string;
  llm: { configured: boolean; model: string | null };
  profile: ProfileSummary | null;
  profileError: string | null;
  configError: string | null;
  market: MarketSummary | null;
  /** Saved area keys from profile.locations.regions, expanded and validated. */
  regions: string[];
  /** Include remote roles outside selected areas within the selected country. */
  remoteAbroad: boolean;
  interests: string[];
  stats: Stats;
  rejects: RejectCount[];
  /** Distinct titles the title filter dropped, for diagnosis. */
  rejectSamples: string[];
  /** The stored track file's version and keyword counts, for diagnosis. */
  /** Why the last plan generation failed, when it did. */
  planError: string | null;
  /** The run plan's target, when one exists. */
  plan: {
    field: string;
    tracks: { key: string; label: string }[];
    exclusions: string[];
  } | null;
  /** Tracks the current profile actually selects. */
  activeTracks: string[];
  /** Their title keywords, for diagnosis. */
  trackTerms: { key: string; include: string[] }[];
  tracksDebug: TracksDebugInfo | null;
  fields: FieldInfo[];
  boards: number;
  /** Plan-scoped enabled boards whose last successful collection is older than the freshness window. */
  staleBoards: number;
  /** Plan-scoped enabled boards never collected successfully. */
  neverCollected: number;
  /** Plan-scoped enabled boards whose last collection attempt failed. */
  failedBoards: number;
  /** Plan-scoped enabled boards the next collection will attempt, respecting the retry cooldown. */
  dueBoards: number;
  /** Last successful board collection, ISO, or null. */
  lastCollectionAt: string | null;
  /** Last successful company-list scan, ISO, or null. */
  lastScan: string | null;
  /** Platforms those companies' boards live on, e.g. 3 for six companies. */
  platforms: number;
  /** Platforms this market reads, as the engine defines them. */
  sources: { name: string; label: string }[];
  markets: MarketOption[];
  running: boolean;
}

export interface JobsResponse {
  jobs: ScoredJob[];
  total: number;
  postings: number;
}

export interface Decision {
  jobId: string;
  label: Stage;
  company: string;
  title: string;
  at: string;
}

export interface DecisionsResponse {
  decisions: Decision[];
}

export const DECISION_MATCH_HEADLINE_FIELDS = ["title", "company"] as const;
export const DECISION_MATCH_CONTEXT_FIELDS = ["note", "location", "description", "stage"] as const;
export const DECISION_MATCH_FIELDS = [
  ...DECISION_MATCH_HEADLINE_FIELDS,
  ...DECISION_MATCH_CONTEXT_FIELDS,
] as const;
export type DecisionMatchField = (typeof DECISION_MATCH_FIELDS)[number];
/** Bound for one note/location/description/stage context entry. */
export const DECISION_MATCH_MAX_SNIPPET_CHARS = 140;
/** Aggregate bound for all context entries on one search hit. */
export const DECISION_MATCH_MAX_CONTEXT_CHARS =
  DECISION_MATCH_CONTEXT_FIELDS.length * DECISION_MATCH_MAX_SNIPPET_CHARS;

export interface DecisionMatchSegment {
  text: string;
  matched: boolean;
}

export interface DecisionMatch {
  field: DecisionMatchField;
  segments: DecisionMatchSegment[];
}

export interface DecisionSearchHit extends Decision {
  matches: DecisionMatch[];
}

export interface DecisionSearchResponse {
  decisions: DecisionSearchHit[];
}

export interface TrackCalibration {
  track: string;
  applied: number;
  skipped: number;
  appliedMedian?: number;
  skippedMedian?: number;
}

export interface Preference {
  term: string;
  applied: number;
  skipped: number;
  appliedRate: number;
  baselineRate: number;
}

export interface ConstraintView {
  id: string;
  kind: string;
  value: string | null;
  note: string;
  status: "proposed" | "confirmed" | "rejected";
  text: string;
}

export interface ShadowView {
  n: number;
  labelled: number;
  meanDelta: number;
  agreement: number;
  needed: number;
  solidAt: number;
  comparison: {
    aucLearned: number | null;
    aucBaseline: number | null;
    interval: { low: number; high: number } | null;
    precision: { k: number; learned: number; baseline: number } | null;
  } | null;
}

export interface LearningResponse {
  applied: number;
  skipped: number;
  enoughLabels: boolean;
  tracks: TrackCalibration[];
  suggestedMinScore: number | null;
  preferences: Preference[];
  constraints: ConstraintView[];
  shadow: ShadowView | null;
}

/** Why a search stopped; the page turns this into one sentence. */
export type SearchFailure = "key" | "rate-limit" | "network" | "other";

export interface RunSummary {
  collected: number | null;
  inserted: number | null;
  evaluated: number | null;
  eligible: number | null;
  scored: number | null;
  matches: number | null;
  /** Discovery only: verified boards in the bands, and how many were stored. */
  found: number | null;
  stored: number | null;
  /** Discovery only: how many boards the directory actually gained. */
  added: number | null;
  /** Discovery only: open roles in the field, across the boards found. */
  matchedRoles: number | null;
  /** Search errors; a non-zero count makes the run a failure. */
  errors: number | null;
  /** Postings whose model scoring failed. */
  failed?: number | null;
  /** Wall-clock duration of the run, in seconds. */
  seconds?: number | null;
  /** Adapters the run read, however many postings each returned. */
  sources?: number | null;
  /** Boards attempted in this run's bounded collection catch-up. */
  boardsAttempted?: number | null;
  boardsSucceeded?: number | null;
  boardsFailed?: number | null;
  /** Due boards left for the next run's catch-up. */
  remainingBoards?: number | null;
  /** True when catch-up paused with due boards remaining. */
  partial?: boolean | null;
  /** The class of search failure, when the run stopped. */
  failure: SearchFailure | null;
}

export interface RunDone {
  code: number | null;
  transcript?: string;
  summary?: RunSummary | null;
  /** "cancelled" when the user stopped the run; not a failure. */
  error?: string | null;
}

/** One live count named by the stage that produced it. */
export type RunProgress =
  | {
      stage: "directory";
      done: number;
      total: number;
      /** Companies with open roles, during the directory sweep. */
      found?: number;
    }
  | {
      stage: "collect";
      /** What collection's done/total count: bounded board batches or feed/adapter sources. */
      unit: "companies" | "sources";
      done: number;
      total: number;
      /** Postings read so far, during collection. */
      postings?: number;
    }
  | {
      stage: "score";
      done: number;
      total: number;
    };

export interface RunLog {
  text: string;
}

export interface RunStage {
  name: string;
}

export interface RunBatch {
  companies: number;
  postings: number;
  scored: number;
}

/** New company names stored during the directory sweep, for the live panel. */
export interface RunCompanies {
  names: string[];
}

/** Event names and payloads of one run SSE stream. */
export interface RunEventMap {
  log: RunLog;
  progress: RunProgress;
  stage: RunStage;
  batch: RunBatch;
  companies: RunCompanies;
  done: RunDone;
}

export type RunEventName = keyof RunEventMap;

export type RunEmitter = <K extends RunEventName>(
  event: K,
  data: RunEventMap[K],
) => void;

export interface OkResponse {
  ok: true;
}

export type SyncFailureCode = "no-public-key" | "no-index" | "disabled" | "error";

export interface SyncResponse {
  /** Active boards in the directory after the attempt, even when sync was unavailable. */
  boards: number;
  builtAt?: string;
  /** Why the signed index could not be used; absent on a verified snapshot. */
  reason?: string;
  /** Machine-readable failure class; branch on this, not on reason prose. */
  code?: SyncFailureCode;
  /** True when a newer signed snapshot was merged (false for the same/older snapshot). */
  updated?: boolean;
  /** New boards added by the index merge. */
  added?: number;
}

/* ---------- local settings ---------- */

export interface SettingsView {
  provider: LlmProvider | null;
  model: string | null;
  hasLlmKey: boolean;
}

/* ---------- profile changes ---------- */

export interface CvResponse {
  profile: {
    name: string;
    headline: string;
    years: number;
    managementYears: number;
    domains: string[];
    stack: string[];
  };
  characters: number;
}

export interface FieldResponse {
  field: string;
  also?: string[];
}

export interface MarketResponse {
  market: MarketSummary;
}

export interface InterestsResponse {
  interests: string[];
}

export interface RegionsResponse {
  regions: string[];
}

export interface RemoteAbroadResponse {
  remoteAbroad: boolean;
}

export interface DiscoverResponse {
  company: { name: string; source: string };
  boards: number;
  note: string | null;
}
