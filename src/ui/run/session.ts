import type { QueryClient } from "@tanstack/react-query";
import type { RunDone } from "../../shared/api.ts";
import {
  parseJsonEvent,
  parseRunBatch,
  parseRunCompanies,
  parseRunDone,
  parseRunLog,
  parseRunProgress,
  parseRunStage,
} from "../../shared/api-validate.ts";
import { afterRun, keys } from "../state/queries.ts";
import { useResultsStore } from "../state/results.ts";
import { useRunStore } from "../state/run.ts";
import { tGlobal } from "../i18n/index.ts";
import { trackEvent } from "../analytics.ts";

/**
 * One run stream for the whole page.
 *
 * This lives outside React on purpose: a run can start from Settings, from the
 * first-run screen or from the match pane, and closing whichever component
 * started it must not close the socket. The engine keeps working in the worker
 * either way, so the only correct owner is the page.
 */
let active: EventSource | null = null;
let client: QueryClient | null = null;
/** A stop was asked for; the done event that follows is not a failure. */
let stopping = false;
/** Runs that chain stages clear their timers here before the stream stops. */
let onCancel: (() => void) | null = null;
/** A component that owns an early-search action registers it for the panel. */
let earlySearchHandler: (() => void) | null = null;
let jobsTimer: ReturnType<typeof setTimeout> | null = null;
let firstMatchTracked = false;

const JOB_REFRESH_MS = 250;

function eventPayload<T>(
  event: Event,
  parse: (value: unknown) => T,
): T | null {
  const raw = parseJsonEvent((event as MessageEvent<string>).data);
  if (raw === null) return null;
  try {
    return parse(raw);
  } catch {
    return null;
  }
}

function refreshJobs(): void {
  if (!client || jobsTimer) return;
  jobsTimer = setTimeout(() => {
    jobsTimer = null;
    if (client) void client.invalidateQueries({ queryKey: keys.jobsRoot });
  }, JOB_REFRESH_MS);
}

function clearJobsTimer(): void {
  if (!jobsTimer) return;
  clearTimeout(jobsTimer);
  jobsTimer = null;
}

/** The query client is needed once per finished run, to refresh the reads. */
export function setRunClient(value: QueryClient): void {
  client = value;
}

/** The owner of a chained run registers its cleanup here. */
export function setCancelHook(value: (() => void) | null): void {
  onCancel = value;
}

/** Lets the page-level progress panel trigger the scan's early search. */
export function setEarlySearchHandler(value: (() => void) | null): void {
  earlySearchHandler = value;
}

export function requestEarlySearch(): void {
  if (!earlySearchHandler) return;
  trackEvent("early_search_clicked");
  earlySearchHandler();
}

export function startRun(
  url: string,
  label: string,
  describe: (done: RunDone) => string,
): void {
  // A second run is refused by the server; do not open a stream for it.
  if (useRunStore.getState().status === "running") return;
  clearJobsTimer();
  firstMatchTracked = false;
  const store = useRunStore.getState();
  store.start(label);
  store.setPhase(
    url.includes("action=scan") ? "scan" : url.includes("action=follow") ? "follow" : "search",
  );

  const source = new EventSource(url);
  active = source;
  let finished = false;
  stopping = false;

  source.addEventListener("log", (event) => {
    const payload = eventPayload(event, parseRunLog);
    if (!payload) return;
    const lines = payload.text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) useRunStore.getState().log(line);
  });

  source.addEventListener("progress", (event) => {
    const value = eventPayload(event, parseRunProgress);
    if (value) useRunStore.getState().setProgress(value);
  });

  source.addEventListener("stage", (event) => {
    const payload = eventPayload(event, parseRunStage);
    if (!payload) return;
    const store = useRunStore.getState();
    store.setStage(payload.name);
    // A count belongs to the stage that produced it; a new stage starts clean.
    store.setProgress(null);
  });

  source.addEventListener("batch", (event) => {
    const value = eventPayload(event, parseRunBatch);
    if (!value) return;
    useRunStore.getState().addBatch(value);
    if (value.scored > 0 && !firstMatchTracked) {
      firstMatchTracked = true;
      trackEvent("first_match_ready");
    }
    // A batch is a reason to read the list, not a reason to poll it. Coalesce
    // back-to-back collection/scoring batches so cards do not flicker.
    refreshJobs();
  });

  source.addEventListener("companies", (event) => {
    const value = eventPayload(event, parseRunCompanies);
    if (value) useRunStore.getState().addCompanies(value.names);
  });

  source.addEventListener("done", (event) => {
    finished = true;
    clearJobsTimer();
    source.close();
    active = null;
    const done = eventPayload(event, parseRunDone);
    if (!done) {
      stopping = false;
      useRunStore.getState().fail(tGlobal("Connection lost — try again."));
      return;
    }
    // The server names its own cancellation; the local flag covers a stream
    // that ends before the server can say so.
    const cancelled = done.code !== 0 && (stopping || done.error === "cancelled");
    stopping = false;
    useRunStore
      .getState()
      .finish(describe(done), done.summary ?? null, done.code !== 0 && !cancelled);
    useResultsStore.getState().clear();
    if (client) {
      for (const key of afterRun) {
        void client.invalidateQueries({ queryKey: key });
      }
    }
  });

  source.onerror = () => {
    if (finished) return;
    clearJobsTimer();
    source.close();
    active = null;
    stopping = false;
    useRunStore.getState().fail(tGlobal("Connection lost — try again."));
  };
}

/**
 * Stop the run. The engine aborts at its next checkpoint, so the stream stays
 * open until the server says it stopped; a later run must not start before then.
 */
export function cancelRun(): void {
  stopping = true;
  onCancel?.();
  const source = active as (EventSource & { stop?: () => void }) | null;
  if (!source) return;
  source.stop?.();
  useRunStore.setState({ label: tGlobal("Stopping…") });
}
