import { useEffect, useState, type ReactNode } from "react";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { keys, profileWriteKey } from "../../state/queries.ts";
import { useResultsStore } from "../../state/results.ts";
import { useRunStore } from "../../state/run.ts";
import { JobCard } from "./JobCard.tsx";
import { useI18n } from "../../i18n/index.ts";
import { JobSkeletonCards, LoadingBar, ResultsLoading } from "../Loading.tsx";
import { MIN_DISPLAY_SCORE } from "../../../shared/score.ts";

/**
 * Every posting at or above the minimum display score (20%), best fit first.
 * Lower scores are stored for diagnostics but never shown.
 */
/** The view survives a refresh: band and search live in the address. */
function fromUrl(): { band: number; q: string; remote: boolean; hybrid: boolean } {
  const params = new URLSearchParams(window.location.search);
  const band = Number(params.get("min") ?? MIN_DISPLAY_SCORE);
  return {
    band: Number.isFinite(band)
      ? Math.min(100, Math.max(MIN_DISPLAY_SCORE, Math.round(band)))
      : MIN_DISPLAY_SCORE,
    q: (params.get("q") ?? "").slice(0, 80),
    remote: params.get("remote") === "1",
    hybrid: params.get("hybrid") === "1",
  };
}

export function Matches({ children }: { children?: ReactNode }) {
  // A run replaces these cards when it finishes; until then they are the
  // previous answer, so they stay readable but clearly not current.
  const { t } = useI18n();
  const running = useRunStore((state) => state.status === "running");
  const uploading = useIsMutating({ mutationKey: profileWriteKey() }) > 0;
  const outdated = useResultsStore((state) => state.outdated);
  const locked = running || uploading;

  const initial = fromUrl();
  const [band, setBand] = useState(initial.band);
  const [bandText, setBandText] = useState(String(initial.band));
  const [query, setQuery] = useState(initial.q);
  const [draft, setDraft] = useState(initial.q);
  const [remote, setRemote] = useState(initial.remote);
  const [hybrid, setHybrid] = useState(initial.hybrid);

  // Typing narrows the list after a pause; the address keeps the view.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(draft.trim()), 300);
    return () => clearTimeout(timer);
  }, [draft]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (band > MIN_DISPLAY_SCORE) params.set("min", String(band));
    else params.delete("min");
    if (query) params.set("q", query);
    else params.delete("q");
    if (remote) params.set("remote", "1");
    else params.delete("remote");
    if (hybrid) params.set("hybrid", "1");
    else params.delete("hybrid");
    const next = params.toString();
    window.history.replaceState(null, "", next ? `?${next}` : window.location.pathname);
  }, [band, query, remote, hybrid]);

  const state = useQuery({ queryKey: keys.state, queryFn: ({ signal }) => api.getState(signal) });
  const jobs = useQuery({
    queryKey: keys.jobs(band, query, remote, hybrid),
    queryFn: ({ signal }) => api.getJobs({ min: band, q: query, remote, hybrid }, signal),
    placeholderData: (previous) => previous,
    enabled: !state.isPending,
  });

  if (state.isPending) return <ResultsLoading />;

  // The directory is not what the reader sees: a board may be retired while its
  // postings remain. Count what was collected, not how many feeds are enabled.
  const collected = state.data?.stats.jobs ?? 0;
  // Before a CV there is nothing to filter, and every posting is unscored.
  const noCv = !state.data?.profile?.cvFile;
  // Filters stay locked until there are jobs to narrow: either visible
  // matches, or scored postings already in the database (so an empty filtered
  // view never traps the user with disabled controls).
  const hasJobs =
    !noCv && (Boolean(jobs.data?.jobs.length) || (state.data?.stats.scored ?? 0) > 0);
  const live = running && Boolean(jobs.data?.jobs.length) && !uploading;
  const stale = uploading || outdated || (running && !live);
  const loadingJobs = !noCv && jobs.isPending;
  const liveEmpty =
    running && !uploading && !query && band <= MIN_DISPLAY_SCORE && !remote && !hybrid;
  let hint = "";
  if (state.isError) {
    hint = t("Could not open local storage");
  } else if (jobs.isError) {
    // A dead server must not look like "no matches": say what happened.
    hint = t("Could not reach the server. Is it still running?");
  } else if (jobs.data) {
    const shown = jobs.data.total;
    if (noCv) {
      hint = t("Add your CV to start searching. Filters unlock once jobs are found — title, company, fit score and why it fits.");
    } else if (running && liveEmpty && shown === 0) {
      hint = t("Looking for matches — they will appear here as they are scored.");
    } else if (collected === 0) {
      hint = t("Nothing collected yet — press Find jobs to fetch postings.");
    } else if (shown) {
      const parts = [t(shown === 1 ? "{count} posting" : "{count} postings", { count: shown.toLocaleString() })];
      if (query) parts.push(t("for “{query}”", { query }));
      if (band > MIN_DISPLAY_SCORE) parts.push(t("at {band}% or above", { band }));
      if (remote) parts.push(t("remote"));
      if (hybrid) parts.push(t("hybrid"));
      hint = parts.length === 1 ? t("{parts}, best fit first", { parts: parts[0] }) : parts.join(" ");
    } else if (query || band > MIN_DISPLAY_SCORE || remote || hybrid) {
      const filters: string[] = [];
      if (query) filters.push(t("search “{query}”", { query }));
      if (band > MIN_DISPLAY_SCORE) filters.push(t("min fit {band}%", { band }));
      if (remote) filters.push(t("Remote"));
      if (hybrid) filters.push(t("Hybrid"));
      hint = t("No posting matches these filters: {filters}.", { filters: filters.join(", ") });
    } else {
      hint = t("No posting scored {min}% or above — press Find jobs to try again.", {
        min: MIN_DISPLAY_SCORE,
      });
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

      {/* Filters stay usable while an existing answer is on screen during a
          rerun; they lock only for a profile write or before jobs exist. */}
      <div className="controls">
          <input
            type="search"
            aria-label={t("Search jobs")}
            placeholder={t("Search title or company")}
            value={draft}
            disabled={uploading || !hasJobs}
            onChange={(event) => setDraft(event.target.value)}
          />
          <input
            type="number"
            aria-label={t("min fit")}
            min={MIN_DISPLAY_SCORE}
            max="100"
            className="tiny"
            placeholder={t("min fit %")}
            value={bandText}
            disabled={uploading || !hasJobs}
            onChange={(event) => {
              const raw = event.target.value;
              setBandText(raw);
              const next = Number(raw);
              setBand(
                raw.trim() === "" || !Number.isFinite(next)
                  ? MIN_DISPLAY_SCORE
                  : Math.min(100, Math.max(MIN_DISPLAY_SCORE, Math.round(next))),
              );
            }}
            onBlur={() => setBandText(String(band))}
          />
          <button
            type="button"
            className="ghost"
            aria-pressed={remote}
            disabled={uploading || !hasJobs}
            onClick={() => setRemote((value) => !value)}
          >
            {t("Remote")}
          </button>
          <button
            type="button"
            className="ghost"
            aria-pressed={hybrid}
            disabled={uploading || !hasJobs}
            onClick={() => setHybrid((value) => !value)}
          >
            {t("Hybrid")}
          </button>
      </div>

      <p className="note" id="resultsHint" aria-busy={loadingJobs}>
        {loadingJobs ? <LoadingBar width={220} height={9} /> : hint}
      </p>
      </div>

      {noCv ? null : jobs.isPending ? (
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

      {children}
    </section>
  );
}
