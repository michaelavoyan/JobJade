import { useEffect, useRef, useState } from "react";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RunDone, RunSummary } from "../../shared/api.ts";
import { api } from "../api/client.ts";
import { useRunStream } from "../hooks/useRunStream.ts";
import { useSyncCompanies } from "../hooks/useSyncCompanies.ts";
import { keys, profileWriteKey } from "../state/queries.ts";
import { useDebugStore } from "../state/debug.ts";
import { setCancelHook, setEarlySearchHandler } from "../run/session.ts";
import { useRunStore } from "../state/run.ts";
import { progressLine, stageLine } from "./progressText.ts";
import { tGlobal, useI18n } from "../i18n/index.ts";
import { trackEvent } from "../analytics.ts";

/** The funnel, in one line: what was fetched, filtered, scored, skipped. */
/** A discovery sweep reports companies, not postings. */
export function describeDiscovery(done: RunDone): string {
  if (done.error === "cancelled") return tGlobal("Stopped.");
  if (done.code !== 0) {
    const reason = (done.error ?? "").trim();
    return reason ? tGlobal("Discovery failed: {reason}", { reason: reason.slice(0, 160) }) : tGlobal("Discovery failed — try again.");
  }
  const summary = done.summary;
  const added = summary?.added ?? 0;
  const roles = summary?.matchedRoles ?? 0;
  const companies = tGlobal("{count} new companies", { count: added.toLocaleString() });
  return roles ? `${companies} · ${tGlobal("{count} roles in your field", { count: roles.toLocaleString() })}` : companies;
}

function remainingNote(summary: RunSummary | null | undefined): string {
  const remaining = summary?.remainingBoards ?? 0;
  if (!summary?.partial || remaining <= 0) return "";
  return ` ${tGlobal("{count} to check on the next search.", { count: remaining.toLocaleString() })}`;
}

/** Runs are minutes long; say how many. */
function took(seconds?: number | null): string {
  if (!seconds || seconds < 1) return "";
  const total = Math.round(seconds);
  return total >= 60 ? `${Math.floor(total / 60)}m ${total % 60}s` : `${total}s`;
}

export function describeRun(done: RunDone, debug: boolean): string {
  if (done.error === "cancelled") return tGlobal("Stopped — results may be partial.");
  if (done.code !== 0) {
    // The reason, not a pointer to a log a visitor cannot open.
    const reason = (done.error ?? "").trim().replace(/^run failed:\s*/i, "");
    return reason ? tGlobal("The run failed: {reason}", { reason: reason.slice(0, 160) }) : tGlobal("The run failed — try again.");
  }
  const summary = done.summary;
  if (!debug) {
    const seconds = took(summary?.seconds);
    // A follow run found companies and then searched them: say both, including
    // "no more", so twelve minutes of sweeping does not read as nothing.
    if (summary?.added != null) {
      const added = summary.added;
      const collected = summary.collected ?? 0;
      const scored = summary.scored ?? 0;
      return (
        tGlobal("Found {added} more companies · {collected} postings · {scored} scored.", { added: added.toLocaleString(), collected: collected.toLocaleString(), scored: scored.toLocaleString() }) +
        remainingNote(summary) +
        (seconds ? ` ${tGlobal("Took {seconds}.", { seconds })}` : "")
      );
    }
    const read =
      summary?.collected != null
        ? ` ${summary.sources
            ? tGlobal("{count} postings read from {sources} sources.", { count: summary.collected.toLocaleString(), sources: summary.sources })
            : tGlobal("{count} postings read.", { count: summary.collected.toLocaleString() })}`
        : "";
    return `${tGlobal("Done.")}${read || ` ${tGlobal("Your matches are on the right.")}`}${remainingNote(summary)}${seconds ? ` ${tGlobal("Took {seconds}.", { seconds })}` : ""}`;
  }
  if (!summary) return tGlobal("Done. Your matches are on the right.");
  const parts: string[] = [];
  if (summary.collected) {
    parts.push(tGlobal("{count} collected", { count: summary.collected }));
  }
  if (summary.evaluated) {
    parts.push(tGlobal("{count} checked", { count: summary.evaluated }));
  }
  if (summary.scored != null) {
    parts.push(tGlobal("{count} scored", { count: summary.scored }));
  }
  if (summary.partial && (summary.remainingBoards ?? 0) > 0) {
    parts.push(
      tGlobal("{count} to check on the next search", {
        count: (summary.remainingBoards ?? 0).toLocaleString(),
      }),
    );
  }
  const seconds = took(summary.seconds);
  const sources = summary.sources
    ? ` · ${tGlobal(summary.sources === 1 ? "{count} source" : "{count} sources", {
        count: summary.sources,
      })}`
    : "";
  if (!parts.length) return tGlobal("Done. Your matches are on the right.");
  return parts.join(" · ") + sources + (seconds ? ` · ${tGlobal("took {seconds}", { seconds })}` : "");
}

export function describeScan(done: RunDone): string {
  if (done.error === "cancelled") return tGlobal("Stopped.");
  if (done.code !== 0) {
    const reason = (done.error ?? "").trim();
    return reason ? tGlobal("The scan failed: {reason}", { reason: reason.slice(0, 160) }) : tGlobal("The scan failed — try again.");
  }
  const added = done.summary?.added ?? 0;
  const roles = done.summary?.matchedRoles ?? 0;
  return tGlobal("{count} new companies", { count: added.toLocaleString() }) +
    (roles ? ` · ${tGlobal("{count} roles in your field", { count: roles.toLocaleString() })}` : "");
}

export function SearchRun({ ownerMode = false }: { ownerMode?: boolean }) {
  const state = useQuery({ queryKey: keys.state, queryFn: ({ signal }) => api.getState(signal) });
  const queryClient = useQueryClient();
  const { run, status, cancel } = useRunStream();
  const { t } = useI18n();
  const label = useRunStore((store) => store.label);
  const progress = useRunStore((store) => store.progress);
  const stage = useRunStore((store) => store.stage);
  const kind = useRunStore((store) => store.kind);
  const running = status === "running";
  // A profile file can exist before a CV is uploaded; the CV is what the run needs.
  const hasProfile = Boolean(state.data?.profile?.cvFile);
  const llmReady = Boolean(state.data?.llm.configured);
  const debug = useDebugStore((store) => store.debug);
  // A CV upload rewrites the profile and the plan; a run started mid-way would
  // score against the half-written one.
  const uploading = useIsMutating({ mutationKey: profileWriteKey() }) > 0;
  // The company list can take minutes; show the last progress line, not a
  // generic "Working…" that looks stuck.
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!running) {
      setHidden(false);
      return;
    }
    const onVisibility = () => setHidden(document.visibilityState === "hidden");
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [running]);

  const [scanning, setScanning] = useState(false);
  // Between the scan's result and the chained search the page is idle but must
  // not accept a second start.
  const [chaining, setChaining] = useState(false);
  const { sync: syncCompanies, syncing } = useSyncCompanies();
  const chainTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The scan was stopped on purpose so the search can start on what it found.
  const stopForSearch = useRef(false);

  useEffect(
    () => () => {
      if (chainTimer.current) clearTimeout(chainTimer.current);
    },
    [],
  );
  const boards = state.data?.boards ?? 0;
  const hasBoards = boards > 0;
  const postings = state.data?.stats.jobs ?? 0;
  const lastScan = state.data?.lastScan ?? null;
  const lastChecked = state.data?.lastCollectionAt ?? lastScan;
  const dueBoards = state.data?.dueBoards ?? 0;
  // A search has already run if postings exist, even when the directory was
  // lost: that is not a first run and must not be explained as one.
  const showSetup = hasProfile && !hasBoards && postings === 0;

  const runResult = (done: RunDone): "ok" | "error" | "cancelled" =>
    done.error === "cancelled" ? "cancelled" : done.code === 0 ? "ok" : "error";

  function startSearch() {
    setScanning(false);
    setChaining(false);
    trackEvent("search_started");
    run("/api/run?action=run", t("Collecting postings…"), (done) => {
      trackEvent("search_completed", { result: runResult(done) });
      return describeRun(done, debug);
    });
  }

  // The early search: the companies already found are searched at once, and
  // the sweep continues inside the same run, adding each new batch as it lands.
  function startFollow() {
    setScanning(false);
    setChaining(false);
    trackEvent("search_started");
    run("/api/run?action=follow", t("Searching the companies found so far…"), (done) => {
      trackEvent("search_completed", { result: runResult(done) });
      return describeRun(done, debug);
    });
  }

  // Stopping during the handover cancels the pending start.
  const clearChain = () => {
    if (chainTimer.current) clearTimeout(chainTimer.current);
  };
  useEffect(() => {
    setCancelHook(clearChain);
    return () => setCancelHook(null);
  }, []);

  // The page-level progress panel asks the scan to stop and chain the follow
  // search; the handler lives here because this component owns that handover.
  const earlyCount = progress?.stage === "directory" ? (progress.found ?? 0) : 0;
  const canSearchEarly =
    running && scanning && progress?.stage === "directory" && earlyCount >= 10;
  useEffect(() => {
    setEarlySearchHandler(
      canSearchEarly
        ? () => {
            stopForSearch.current = true;
            cancel();
          }
        : null,
    );
    useRunStore.getState().setEarlySearch(canSearchEarly);
    return () => {
      setEarlySearchHandler(null);
      useRunStore.getState().setEarlySearch(false);
    };
  }, [canSearchEarly, cancel]);

  const start = async () => {
    if (syncing) return;
    try {
      const synced = await syncCompanies();
      if (synced === null) return;
      if (!synced.reason) {
        startSearch();
        return;
      }
    } catch {
      /* no verified index: keep the existing directory or scan as before */
    }
    if (hasBoards) {
      startSearch();
      return;
    }
    setScanning(true);
    trackEvent("first_scan_started");
    run("/api/run?action=scan", t("Finding companies for your CV…"), (done) => {
      setScanning(false);
      const intentionalStop = stopForSearch.current;
      trackEvent("first_scan_completed", {
        result: runResult(done) === "cancelled" || intentionalStop ? "cancelled" : runResult(done),
      });
      if (stopForSearch.current) {
        stopForSearch.current = false;
        setChaining(true);
        void queryClient.invalidateQueries({ queryKey: keys.state }).then(() => {
          chainTimer.current = setTimeout(startFollow, 300);
        });
        return t("Stopping the sweep to search the companies found so far…");
      }
      if (done.code === 0) {
        // Let the user see what the scan bought before the search starts.
        const added = done.summary?.added ?? 0;
        setChaining(true);
        chainTimer.current = setTimeout(startSearch, 2_000);
        return added
          ? t("{count} companies found. Starting the job search…", { count: added })
          : t("Companies found. Starting the job search…");
      }
      return describeScan(done);
    });
  };

  return (
    <>
      {showSetup ? (
        <section className="first-run-screen">
          <button
            id="search"
            type="button"
            className={"primary big" + (running ? " busy" : "")}
            disabled={!llmReady || running || chaining || uploading || syncing}
            onClick={start}
          >
            {running && scanning ? (
              <>
                <span className="spinner" /> {t("Building…")}
              </>
            ) : chaining || syncing ? (
              t("Starting the search…")
            ) : (
              t("Start setup and search")
            )}
          </button>
          <p className="note">
            {t("Keep this tab open; the run stops when it closes.")}{" "}
            {t("Completed batches are saved; the next search continues from there.")}
            {ownerMode
              ? ` ${t("The owner pays for these calls, so the first run uses a large share of the daily limit.")}`
              : ""}
          </p>
        </section>
      ) : (
        <>
          <button
            id="search"
            type="button"
            className={"primary big" + (running ? " busy" : "")}
            disabled={!hasProfile || !llmReady || running || chaining || uploading || syncing}
            onClick={start}
          >
            {running && !scanning ? (
              <>
                <span className="spinner" /> {t("Searching…")}
              </>
            ) : chaining || syncing ? (
              t("Starting the search…")
            ) : (
              t("Find jobs")
            )}
          </button>
          {hasBoards && !running && !chaining ? (
            <p className="note">
              {t(boards === 1 ? "{count} company in the directory" : "{count} companies in the directory", { count: boards.toLocaleString() })}
              {lastChecked ? ` · ${t("last checked {date}", { date: new Date(lastChecked).toLocaleDateString() })}` : ""}
              {dueBoards > 0 ? ` · ${t("{count} to check on the next search", { count: dueBoards.toLocaleString() })}` : ""}
            </p>
          ) : postings > 0 && !running && !chaining ? (
            <p className="note">
              {t("No company list stored. The next search rebuilds it first, then re-scores the {count} postings already in this browser.", { count: postings.toLocaleString() })}
            </p>
          ) : null}
        </>
      )}

      <p
        id="searchStatus"
        className={"note" + (kind || (hasProfile && !llmReady) ? " bad" : "")}
      >
        {running
          ? label === t("Stopping…")
            ? label
            : debug
              ? label || stageLine(stage) || t("Working…")
              : progressLine(progress) ?? stageLine(stage) ?? t("Working…")
          : label
            ? label
            : !hasProfile
              ? t("Add your CV first.")
              : !llmReady
                ? t("Add a model key in Settings before searching.")
                : hasBoards || postings > 0
                  ? ""
                  : t("JobJade will find companies first.")}
      </p>
      {running && hidden ? (
        <p className="note bad">
          {t("This tab is in the background. Keep it visible: a suspended tab can pause the run.")}
        </p>
      ) : null}
    </>
  );
}
