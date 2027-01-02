import {
  DECISION_MATCH_CONTEXT_FIELDS,
  DECISION_MATCH_FIELDS,
  DECISION_MATCH_MAX_CONTEXT_CHARS,
  DECISION_MATCH_MAX_SNIPPET_CHARS,
  isStage,
  type ConstraintView,
  type CvResponse,
  type Decision,
  type DecisionMatch,
  type DecisionMatchField,
  type DecisionMatchSegment,
  type DecisionSearchHit,
  type DecisionSearchResponse,
  type DecisionsResponse,
  type Job,
  type JobsResponse,
  type Lang,
  type LearningResponse,
  type MarketResponse,
  type MarketSummary,
  type OkResponse,
  type Preference,
  type ProfileSummary,
  type RemoteAbroadResponse,
  type InterestsResponse,
  type RegionsResponse,
  type RunBatch,
  type RunCompanies,
  type RunDone,
  type RunLog,
  type RunProgress,
  type RunStage,
  type RunSummary,
  type ScoredJob,
  type SettingsView,
  type ShadowView,
  type StateResponse,
  type SyncFailureCode,
  type SyncResponse,
  type TrackCalibration,
} from "./api.ts";
import { isLlmProvider } from "./providers.ts";
import type { MarketOption } from "./market-options.ts";

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isStr = (value: unknown): value is string => typeof value === "string";
const isNum = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isBool = (value: unknown): value is boolean => typeof value === "boolean";
const isLang = (value: unknown): value is Lang =>
  value === "he" || value === "en" || value === "mixed" || value === "und";
const isStrArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isStr);
const isRecordOfStrings = (value: unknown): value is Record<string, string> =>
  isRec(value) && Object.values(value).every(isStr);
const isStrRecordArray = (value: unknown): value is Record<string, string[]> =>
  isRec(value) && Object.values(value).every(isStrArray);

function invalid(name: string): never {
  throw new Error(`invalid ${name} response`);
}

function parseProfile(value: unknown): ProfileSummary | null {
  if (value === null) return null;
  if (!isRec(value)) invalid("profile");
  if (
    !isStr(value.name) ||
    !(value.cvFile === null || isStr(value.cvFile)) ||
    !isStr(value.field) ||
    !isStrArray(value.alsoFields) ||
    !isStr(value.headline) ||
    !isNum(value.years) ||
    !isNum(value.managementYears) ||
    !isNum(value.stack) ||
    !isNum(value.domains) ||
    !isNum(value.locations) ||
    !Array.isArray(value.tracks) ||
    !value.tracks.every((track) => isRec(track) && isStr(track.key) && isStr(track.label)) ||
    !(value.compFloor === null || isRec(value.compFloor))
  ) {
    invalid("profile");
  }
  return value as unknown as ProfileSummary;
}

function parseMarket(value: unknown): MarketSummary | null {
  if (value === null) return null;
  if (
    !isRec(value) ||
    !isStr(value.country) ||
    !isStr(value.currency) ||
    !isStr(value.period) ||
    !isStrArray(value.regions) ||
    !isStrRecordArray(value.groups) ||
    !isRecordOfStrings(value.labels)
  ) {
    invalid("market");
  }
  return value as unknown as MarketSummary;
}

function parseMarketOption(value: unknown): MarketOption {
  if (
    !isRec(value) ||
    !isStr(value.code) ||
    !isStr(value.label) ||
    (value.launch !== "public" && value.launch !== "debug")
  ) {
    invalid("market option");
  }
  return value as unknown as MarketOption;
}

export function parseStateResponse(value: unknown): StateResponse {
  if (
    !isRec(value) ||
    !isStr(value.configDir) ||
    !isRec(value.llm) ||
    !isBool(value.llm.configured) ||
    !(value.llm.model === null || isStr(value.llm.model)) ||
    !(value.profile === null || isRec(value.profile)) ||
    !(value.profileError === null || isStr(value.profileError)) ||
    !(value.configError === null || isStr(value.configError)) ||
    !(value.regions !== undefined && isStrArray(value.regions)) ||
    !isBool(value.remoteAbroad) ||
    !isStrArray(value.interests) ||
    !isRec(value.stats) ||
    !["jobs", "active", "scored", "decisions", "rejects"].every((key) => isNum((value.stats as Rec)[key])) ||
    !Array.isArray(value.rejects) ||
    !value.rejects.every((entry) => isRec(entry) && isStr(entry.reason) && isNum(entry.n)) ||
    !isStrArray(value.rejectSamples) ||
    !(value.planError === null || isStr(value.planError)) ||
    !(
      value.plan === null ||
      (isRec(value.plan) &&
        isStr(value.plan.field) &&
        Array.isArray(value.plan.tracks) &&
        value.plan.tracks.every((track) => isRec(track) && isStr(track.key) && isStr(track.label)) &&
        isStrArray(value.plan.exclusions))
    ) ||
    !isStrArray(value.activeTracks) ||
    !Array.isArray(value.trackTerms) ||
    !value.trackTerms.every((entry) => isRec(entry) && isStr(entry.key) && isStrArray(entry.include)) ||
    !(
      value.tracksDebug === null ||
      (isRec(value.tracksDebug) &&
        isNum(value.tracksDebug.version) &&
        Array.isArray(value.tracksDebug.tracks) &&
        value.tracksDebug.tracks.every(
          (track) =>
            isRec(track) && isStr(track.key) && isNum(track.includes) && isBool(track.enabled),
        ))
    ) ||
    !Array.isArray(value.fields) ||
    !value.fields.every((field) => isRec(field) && isStr(field.id) && isStr(field.label)) ||
    !isNum(value.boards) ||
    !isNum(value.staleBoards) ||
    !isNum(value.neverCollected) ||
    !isNum(value.failedBoards) ||
    !isNum(value.dueBoards) ||
    !(value.lastCollectionAt === null || isStr(value.lastCollectionAt)) ||
    !(value.lastScan === null || isStr(value.lastScan)) ||
    !isNum(value.platforms) ||
    !Array.isArray(value.sources) ||
    !value.sources.every((source) => isRec(source) && isStr(source.name) && isStr(source.label)) ||
    !Array.isArray(value.markets) ||
    !isBool(value.running)
  ) {
    invalid("state");
  }
  parseProfile(value.profile);
  parseMarket(value.market);
  value.markets.forEach(parseMarketOption);
  return value as unknown as StateResponse;
}

function parseComp(value: unknown): void {
  if (value === undefined) return;
  if (!isRec(value)) invalid("compensation");
  if (value.amount !== undefined && !isNum(value.amount)) invalid("compensation");
  if (value.currency !== undefined && !isStr(value.currency)) invalid("compensation");
  if (
    value.period !== undefined &&
    value.period !== "month" &&
    value.period !== "year" &&
    value.period !== "hour" &&
    value.period !== "day"
  ) {
    invalid("compensation");
  }
  if (value.raw !== undefined && !isStr(value.raw)) invalid("compensation");
}

function parseJob(value: unknown): ScoredJob {
  if (
    !isRec(value) ||
    !isStr(value.id) ||
    !isStr(value.source) ||
    !isStr(value.company) ||
    !isStr(value.title) ||
    !isStr(value.url) ||
    !isStrArray(value.locations) ||
    !isBool(value.remote) ||
    !isBool(value.hybrid) ||
    !isStr(value.description) ||
    !(value.postedAt === undefined || isStr(value.postedAt)) ||
    !isLang(value.lang) ||
    !isStr(value.country) ||
    !isStr(value.track) ||
    !isNum(value.score) ||
    !isStrArray(value.reasons) ||
    !isStrArray(value.flags)
  ) {
    invalid("jobs");
  }
  parseComp(value.comp);
  return value as unknown as ScoredJob;
}

export function parseJobsResponse(value: unknown): JobsResponse {
  if (
    !isRec(value) ||
    !Array.isArray(value.jobs) ||
    !isNum(value.total) ||
    !isNum(value.postings)
  ) {
    invalid("jobs");
  }
  value.jobs.forEach(parseJob);
  return value as unknown as JobsResponse;
}

function parseDecision(value: unknown): Decision {
  if (
    !isRec(value) ||
    !isStr(value.jobId) ||
    !isStr(value.label) ||
    !isStage(value.label) ||
    !isStr(value.company) ||
    !isStr(value.title) ||
    !isStr(value.at)
  ) {
    invalid("decisions");
  }
  return value as unknown as Decision;
}

export function parseDecisionsResponse(value: unknown): DecisionsResponse {
  if (!isRec(value) || !Array.isArray(value.decisions)) invalid("decisions");
  value.decisions.forEach(parseDecision);
  return value as unknown as DecisionsResponse;
}

const DECISION_MATCH_FIELD_SET = new Set<string>(DECISION_MATCH_FIELDS);
const DECISION_CONTEXT_FIELD_SET = new Set<string>(DECISION_MATCH_CONTEXT_FIELDS);

function parseDecisionSegment(value: unknown): DecisionMatchSegment {
  if (!isRec(value) || !isStr(value.text) || !value.text || !isBool(value.matched)) {
    invalid("decisions");
  }
  return value as unknown as DecisionMatchSegment;
}

function parseDecisionMatch(value: unknown): DecisionMatch {
  if (!isRec(value) || !isStr(value.field)) invalid("decisions");
  const field = value.field as DecisionMatchField;
  if (!DECISION_MATCH_FIELD_SET.has(field)) invalid("decisions");
  if (!Array.isArray(value.segments) || !value.segments.length) invalid("decisions");
  const segments = value.segments.map(parseDecisionSegment);
  const text = segments.map((segment) => segment.text).join("");
  if (segments.length > text.length) invalid("decisions");
  if (!segments.some((segment) => segment.matched)) invalid("decisions");
  if (
    DECISION_CONTEXT_FIELD_SET.has(field) &&
    text.length > DECISION_MATCH_MAX_SNIPPET_CHARS
  ) {
    invalid("decisions");
  }
  return { field, segments };
}

function parseDecisionSearchHit(value: unknown): DecisionSearchHit {
  const decision = parseDecision(value);
  if (
    !isRec(value) ||
    !Array.isArray(value.matches) ||
    value.matches.length > DECISION_MATCH_FIELDS.length
  ) {
    invalid("decisions");
  }
  const matches = value.matches.map(parseDecisionMatch);
  const fields = new Set<DecisionMatchField>();
  let contextChars = 0;
  for (const match of matches) {
    if (fields.has(match.field)) invalid("decisions");
    fields.add(match.field);
    const text = match.segments.map((segment) => segment.text).join("");
    if (match.field === "title" && text !== decision.title) invalid("decisions");
    if (match.field === "company" && text !== decision.company) invalid("decisions");
    if (match.field === "stage" && text !== decision.label) invalid("decisions");
    if (DECISION_CONTEXT_FIELD_SET.has(match.field)) {
      contextChars += text.length;
      if (contextChars > DECISION_MATCH_MAX_CONTEXT_CHARS) invalid("decisions");
    }
  }
  return {
    jobId: decision.jobId,
    label: decision.label,
    company: decision.company,
    title: decision.title,
    at: decision.at,
    matches,
  };
}

export function parseDecisionSearchResponse(value: unknown): DecisionSearchResponse {
  if (!isRec(value) || !Array.isArray(value.decisions)) invalid("decisions");
  return { decisions: value.decisions.map(parseDecisionSearchHit) };
}

function parseTrackCalibration(value: unknown): TrackCalibration {
  if (
    !isRec(value) ||
    !isStr(value.track) ||
    !isNum(value.applied) ||
    !isNum(value.skipped) ||
    (value.appliedMedian !== undefined && !isNum(value.appliedMedian)) ||
    (value.skippedMedian !== undefined && !isNum(value.skippedMedian))
  ) {
    invalid("learning");
  }
  return value as unknown as TrackCalibration;
}

function parsePreference(value: unknown): Preference {
  if (
    !isRec(value) ||
    !isStr(value.term) ||
    !isNum(value.applied) ||
    !isNum(value.skipped) ||
    !isNum(value.appliedRate) ||
    !isNum(value.baselineRate)
  ) {
    invalid("learning");
  }
  return value as unknown as Preference;
}

function parseConstraint(value: unknown): ConstraintView {
  if (
    !isRec(value) ||
    !isStr(value.id) ||
    !isStr(value.kind) ||
    !(value.value === null || isStr(value.value)) ||
    !isStr(value.note) ||
    !isStr(value.text) ||
    (value.status !== "proposed" && value.status !== "confirmed" && value.status !== "rejected")
  ) {
    invalid("learning");
  }
  return value as unknown as ConstraintView;
}

function parseShadow(value: unknown): ShadowView | null {
  if (value === null) return null;
  if (
    !isRec(value) ||
    !["n", "labelled", "meanDelta", "agreement", "needed", "solidAt"].every((key) =>
      isNum(value[key]),
    ) ||
    !(value.comparison === null || isRec(value.comparison))
  ) {
    invalid("learning");
  }
  const comparison = value.comparison as Rec | null;
  if (comparison) {
    if (
      !(comparison.aucLearned === null || isNum(comparison.aucLearned)) ||
      !(comparison.aucBaseline === null || isNum(comparison.aucBaseline)) ||
      !(
        comparison.interval === null ||
        (isRec(comparison.interval) &&
          isNum(comparison.interval.low) &&
          isNum(comparison.interval.high))
      ) ||
      !(
        comparison.precision === null ||
        (isRec(comparison.precision) &&
          isNum(comparison.precision.k) &&
          isNum(comparison.precision.learned) &&
          isNum(comparison.precision.baseline))
      )
    ) {
      invalid("learning");
    }
  }
  return value as unknown as ShadowView;
}

export function parseLearningResponse(value: unknown): LearningResponse {
  if (
    !isRec(value) ||
    !isNum(value.applied) ||
    !isNum(value.skipped) ||
    !isBool(value.enoughLabels) ||
    !Array.isArray(value.tracks) ||
    !(value.suggestedMinScore === null || isNum(value.suggestedMinScore)) ||
    !Array.isArray(value.preferences) ||
    !Array.isArray(value.constraints)
  ) {
    invalid("learning");
  }
  value.tracks.forEach(parseTrackCalibration);
  value.preferences.forEach(parsePreference);
  value.constraints.forEach(parseConstraint);
  parseShadow(value.shadow);
  return value as unknown as LearningResponse;
}

export function parseSettingsView(value: unknown): SettingsView {
  if (
    !isRec(value) ||
    !(value.provider === null || isLlmProvider(value.provider)) ||
    !(value.model === null || isStr(value.model)) ||
    !isBool(value.hasLlmKey)
  ) {
    invalid("settings");
  }
  return value as unknown as SettingsView;
}

export function parseCvResponse(value: unknown): CvResponse {
  if (
    !isRec(value) ||
    !isRec(value.profile) ||
    !isStr(value.profile.name) ||
    !isStr(value.profile.headline) ||
    !isNum(value.profile.years) ||
    !isNum(value.profile.managementYears) ||
    !isStrArray(value.profile.domains) ||
    !isStrArray(value.profile.stack) ||
    !isNum(value.characters)
  ) {
    invalid("CV");
  }
  return value as unknown as CvResponse;
}

export function parseMarketResponse(value: unknown): MarketResponse {
  if (!isRec(value)) invalid("market");
  const market = parseMarket(value.market);
  if (!market) invalid("market");
  return { market };
}

export function parseInterestsResponse(value: unknown): InterestsResponse {
  if (!isRec(value) || !isStrArray(value.interests)) invalid("interests");
  return { interests: value.interests };
}

export function parseRegionsResponse(value: unknown): RegionsResponse {
  if (!isRec(value) || !isStrArray(value.regions)) invalid("regions");
  return { regions: value.regions };
}

export function parseRemoteAbroadResponse(value: unknown): RemoteAbroadResponse {
  if (!isRec(value) || !isBool(value.remoteAbroad)) invalid("remote-abroad");
  return { remoteAbroad: value.remoteAbroad };
}

export function parseOkResponse(value: unknown): OkResponse {
  if (!isRec(value) || value.ok !== true) invalid("operation");
  return { ok: true };
}

const SYNC_FAILURE_CODES: readonly SyncFailureCode[] = [
  "no-public-key",
  "no-index",
  "disabled",
  "error",
];
const isSyncFailureCode = (value: unknown): value is SyncFailureCode =>
  SYNC_FAILURE_CODES.includes(value as SyncFailureCode);

export function parseSyncResponse(value: unknown): SyncResponse {
  if (
    !isRec(value) ||
    !isNum(value.boards) ||
    (value.builtAt !== undefined && !isStr(value.builtAt)) ||
    (value.reason !== undefined && !isStr(value.reason)) ||
    (value.code !== undefined && !isSyncFailureCode(value.code)) ||
    (value.updated !== undefined && !isBool(value.updated)) ||
    (value.added !== undefined && !isNum(value.added))
  ) {
    invalid("company sync");
  }
  return {
    boards: value.boards,
    ...(value.builtAt !== undefined ? { builtAt: value.builtAt } : {}),
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
    ...(value.code !== undefined ? { code: value.code } : {}),
    ...(value.updated !== undefined ? { updated: value.updated } : {}),
    ...(value.added !== undefined ? { added: value.added } : {}),
  };
}

export function parseJsonEvent(text: string): unknown | null {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function parseRunLog(value: unknown): RunLog {
  if (!isRec(value) || !isStr(value.text)) invalid("run log");
  return { text: value.text };
}

export function parseRunProgress(value: unknown): RunProgress {
  if (!isRec(value) || !isNum(value.done) || !isNum(value.total)) {
    invalid("run progress");
  }
  if (value.stage === "directory") {
    if (
      value.unit !== undefined ||
      value.postings !== undefined ||
      (value.found !== undefined && !isNum(value.found))
    ) {
      invalid("run progress");
    }
    return {
      stage: "directory",
      done: value.done,
      total: value.total,
      ...(value.found !== undefined ? { found: value.found } : {}),
    };
  }
  if (value.stage === "collect") {
    if (
      (value.unit !== "companies" && value.unit !== "sources") ||
      value.found !== undefined ||
      (value.postings !== undefined && !isNum(value.postings))
    ) {
      invalid("run progress");
    }
    return {
      stage: "collect",
      unit: value.unit,
      done: value.done,
      total: value.total,
      ...(value.postings !== undefined ? { postings: value.postings } : {}),
    };
  }
  if (value.stage === "score") {
    if (value.unit !== undefined || value.found !== undefined || value.postings !== undefined) {
      invalid("run progress");
    }
    return { stage: "score", done: value.done, total: value.total };
  }
  invalid("run progress");
}

export function parseRunStage(value: unknown): RunStage {
  if (!isRec(value) || !isStr(value.name) || !value.name) invalid("run stage");
  return { name: value.name };
}

export function parseRunBatch(value: unknown): RunBatch {
  if (
    !isRec(value) ||
    !isNum(value.companies) ||
    !isNum(value.postings) ||
    !isNum(value.scored)
  ) {
    invalid("run batch");
  }
  return { companies: value.companies, postings: value.postings, scored: value.scored };
}

export function parseRunCompanies(value: unknown): RunCompanies {
  if (!isRec(value) || !isStrArray(value.names)) invalid("run companies");
  return { names: value.names };
}

function parseRunSummary(value: unknown): RunSummary {
  if (!isRec(value)) invalid("run summary");
  const count = (key: string, optional = false): void => {
    if (value[key] === undefined && optional) return;
    if (!(value[key] === null || isNum(value[key]))) invalid("run summary");
  };
  for (const key of [
    "collected",
    "inserted",
    "evaluated",
    "eligible",
    "scored",
    "matches",
    "found",
    "stored",
    "added",
    "matchedRoles",
    "errors",
  ]) {
    count(key);
  }
  for (const key of [
    "failed",
    "seconds",
    "sources",
    "boardsAttempted",
    "boardsSucceeded",
    "boardsFailed",
    "remainingBoards",
  ]) {
    count(key, true);
  }
  if (value.partial !== undefined && !(value.partial === null || isBool(value.partial))) {
    invalid("run summary");
  }
  if (
    !(
      value.failure === null ||
      value.failure === "key" ||
      value.failure === "rate-limit" ||
      value.failure === "network" ||
      value.failure === "other"
    )
  ) {
    invalid("run summary");
  }
  return value as unknown as RunSummary;
}

export function parseRunDone(value: unknown): RunDone {
  if (
    !isRec(value) ||
    !(value.code === null || isNum(value.code)) ||
    (value.transcript !== undefined && !isStr(value.transcript)) ||
    (value.error !== undefined && !(value.error === null || isStr(value.error))) ||
    (value.summary !== undefined && !(value.summary === null || isRec(value.summary)))
  ) {
    invalid("run result");
  }
  if (isRec(value.summary)) parseRunSummary(value.summary);
  return value as unknown as RunDone;
}
