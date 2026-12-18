import { useEffect, useState } from "react";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { keys } from "../../state/queries.ts";
import { useResultsStore } from "../../state/results.ts";
import { useRunStore } from "../../state/run.ts";
import { HiddenPanel } from "../hidden/HiddenPanel.tsx";
import { LearningPanel } from "../learning/LearningPanel.tsx";
import { JobCard } from "./JobCard.tsx";
import { SampleMatch } from "./SampleMatch.tsx";
import { useI18n } from "../../i18n/index.ts";
import { JobSkeletonCards, LoadingBar, ResultsLoading } from "../Loading.tsx";

/**
 * Every posting the model judged above zero, best fit first. There is no
 * manual floor: a score of 0 means "not for this candidate" and never appears.
 */
/** The view survives a refresh: band and search live in the address. */
function fromUrl(): { band: number; q: string; remote: boolean } {
  const params = new URLSearchParams(window.location.search);
  const band = Number(params.get("min") ?? 1);
  return {
    band: Number.isFinite(band) && band > 1 ? Math.min(100, band) : 1,
    q: (params.get("q") ?? "").slice(0, 80),
    remote: params.get("remote") === "1",
  };
}

export function Matches() {
  // A run replaces these cards when it finishes; until then they are the
  // previous answer, so they stay readable but clearly not current.
  const { t } = useI18n();
  const running = useRunStore((state) => state.status === "running");
  const uploading = useIsMutating({ mutationKey: ["profile"] }) > 0;
  const outdated = useResultsStore((state) => state.outdated);
  const locked = running || uploading;

  const initial = fromUrl();
  const [band, setBand] = useState(initial.band);
  const [query, setQuery] = useState(initial.q);
  const [draft, setDraft] = useState(initial.q);
  const [remote, setRemote] = useState(initial.remote);

  // Typing narrows the list after a pause; the address keeps the view.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(draft.trim()), 300);
    return () => clearTimeout(timer);
  }, [draft]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (band > 1) params.set("min", String(band));
    else params.delete("min");
    if (query) params.set("q", query);
    else params.delete("q");
    if (remote) params.set("remote", "1");
    else params.delete("remote");
    const next = params.toString();
    window.history.replaceState(null, "", next ? `?${next}` : window.location.pathname);
  }, [band, query, remote]);

  const state = useQuery({ queryKey: keys.state, queryFn: api.getState });
  const jobs = useQuery({
    queryKey: keys.jobs(band, query, remote),
    queryFn: () => api.getJobs({ min: band, q: query, remote }),
    placeholderData: (previous) => previous,
    enabled: !state.isPending,
  });

  if (state.isPending) return <ResultsLoading />;

  // The directory is not what the reader sees: a board may be retired while its
  // postings remain. Count what was collected, not how many feeds are enabled.
  const collected = state.data?.stats.jobs ?? 0;
  // Before a CV there is nothing to filter, and every posting is unscored.
  const noCv = !state.data?.profile?.cvFile;
  const live = running && Boolean(jobs.data?.jobs.length) && !uploading;
  const stale = uploading || outdated || (running && !live);
  const loadingJobs = !noCv && jobs.isPending;
  const liveEmpty = running && !uploading && !query && band <= 1 && !remote;
  let hint = "";
  if (jobs.isError) {
    // A dead server must not look like "no matches": say what happened.
    hint = t("Could not reach the server. Is it still running?");
  } else if (jobs.data) {
    const shown = jobs.data.total;
    if (noCv) {
      hint = t("Add your CV to unlock search and filters. Your matches appear here after the first search — title, company, fit score and why it fits.");
    } else if (running && liveEmpty && shown === 0) {
      hint = t("Looking for matches — they will appear here as they are scored.");
    } else if (collected === 0) {
      hint = t("Nothing collected yet — press Find jobs to read the directory.");
    } else if (shown) {
      const parts = [t(shown === 1 ? "{count} posting" : "{count} postings", { count: shown.toLocaleString() })];
      if (query) parts.push(t("for “{query}”", { query }));
      if (band > 1) parts.push(t("at {band}% or above", { band }));
      if (remote) parts.push(t("remote"));
      hint = parts.length === 1 ? t("{parts}, best fit first", { parts: parts[0] }) : parts.join(" ");
    } else if (query || band > 1 || remote) {
      const filters: string[] = [];
      if (query) filters.push(t("search “{query}”", { query }));
      if (band > 1) filters.push(t("min fit {band}%", { band }));
      if (remote) filters.push(t("Remote only"));
      hint = t("No posting matches these filters: {filters}.", { filters: filters.join(", ") });
    } else {
      hint = t("No posting scored above zero — press Find jobs to try again.");
    }
  }

  return (
    <section
      className={"results" + (live ? " live" : "") + (stale ? " stale" : "")}
      aria-busy={running || uploading}
    >
      <div className="results-top">
      <div className="results-head">
        <h2>
          {t("Matches")}
          {running || uploading ? (
            <span className="updating">
              <span className="spinner" /> <span>{t("updating")}</span>
              {live ? <span className="live-note"> · {t("showing matches so far")}</span> : null}
            </span>
          ) : outdated ? (
            <span className="updating">{t("outdated — run again")}</span>
          ) : null}
        </h2>
      </div>

      {/* The controls keep their place before a CV, disabled: nothing jumps
          when the CV arrives and the search controls become usable. */}
      <div className="controls">
          <input
            type="search"
            aria-label={t("Search jobs")}
            placeholder={t("Search title or company")}
            value={draft}
            disabled={locked || noCv}
            onChange={(event) => setDraft(event.target.value)}
          />
          <input
            type="number"
            aria-label={t("min fit")}
            min="0"
            max="100"
            className="tiny"
            placeholder={t("min fit %")}
            value={band > 1 ? String(band) : ""}
            disabled={locked || noCv}
            onChange={(event) => {
              const next = Number(event.target.value);
              setBand(
                event.target.value.trim() === "" || !Number.isFinite(next)
                  ? 1
                  : Math.min(100, Math.max(1, Math.round(next))),
              );
            }}
          />
          <button
            type="button"
            className="ghost"
            aria-pressed={remote}
            disabled={locked || noCv}
            onClick={() => setRemote((value) => !value)}
          >
            {t("Remote only")}
          </button>
      </div>

      <p className="note" id="resultsHint" aria-busy={loadingJobs}>
        {loadingJobs ? <LoadingBar width={220} height={9} /> : hint}
      </p>
      </div>

      {noCv ? (
        uploading ? null : (
          <div id="jobs" className="sample-jobs">
            <SampleMatch />
          </div>
        )
      ) : jobs.isPending ? (
        <div id="jobs" aria-hidden="true">
          <JobSkeletonCards />
        </div>
      ) : (
        <div id="jobs">
          {jobs.data?.jobs.map((job) => (
            <JobCard key={job.id} job={job} query={query} locked={running} />
          ))}
        </div>
      )}

      <HiddenPanel />
      <LearningPanel />
    </section>
  );
}
