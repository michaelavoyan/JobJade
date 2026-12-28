import { useRunStream } from "../hooks/useRunStream.ts";
import { requestEarlySearch } from "../run/session.ts";
import { useRunStore } from "../state/run.ts";
import { ProgressPanel } from "./ProgressPanel.tsx";
import { progressLine, stageLine } from "./progressText.ts";
import { useDebugStore } from "../state/debug.ts";
import { useElapsed } from "../hooks/useElapsed.ts";
import { useI18n } from "../i18n/index.ts";

const RUN_STEPS = [
  "Reading your CV and planning the search",
  "Reading the open roles",
  "Scoring matches against your CV",
  "Preparing your matches",
];

const SCAN_STEPS = ["Finding companies hiring for your roles"];

/** The early search does the sweep and the scoring in one run. */
const FOLLOW_STEPS = [
  "Reading companies already found",
  "Finding more companies hiring for your roles",
  "Scoring matches against your CV",
  "Preparing your matches",
];

/** The engine names its stage; the panel maps the name to a step per phase. */
const STAGE_INDEX: Record<"scan" | "search" | "follow", Record<string, number>> = {
  scan: { plan: 0, directory: 0, discovery: 0, sweep: 0 },
  search: { plan: 0, existing: 0, collect: 1, discovery: 1, prepare: 2, score: 2, digest: 3 },
  follow: { existing: 0, directory: 1, sweep: 1, discovery: 1, collect: 1, prepare: 2, score: 2, digest: 3 },
};

/**
 * The page's one run panel, mounted above the wizard. It is outside every
 * component that can start a run, so closing Settings cannot hide progress or
 * leave an orphaned run with no Stop.
 */
export function RunPanel() {
  const running = useRunStore((store) => store.status === "running");
  const label = useRunStore((store) => store.label);
  const phase = useRunStore((store) => store.phase);
  const stage = useRunStore((store) => store.stage);
  const counters = useRunStore((store) => store.counters);
  const startedAt = useRunStore((store) => store.startedAt);
  const elapsedText = useElapsed(running, startedAt);
  const progress = useRunStore((store) => store.progress);
  const foundCompanies = useRunStore((store) => store.foundCompanies);
  const earlySearch = useRunStore((store) => store.earlySearch);
  const debug = useDebugStore((store) => store.debug);
  const { cancel } = useRunStream();
  const { t } = useI18n();
  const scanning = phase === "scan";
  const following = phase === "follow";
  const counted = counters.postings > 0 || counters.scored > 0;
  const base = counted
    ? t("{companies} companies · {postings} postings · {scored} scored", { companies: counters.companies, postings: counters.postings, scored: counters.scored })
    : (debug ? label : stageLine(stage)) || t("starting");
  const note = running && elapsedText ? `${base} · ${elapsedText}` : base;
  const detail = progressLine(progress) ?? undefined;
  const phaseKey = following ? "follow" : scanning ? "scan" : "search";
  const steps = (phaseKey === "follow" ? FOLLOW_STEPS : phaseKey === "scan" ? SCAN_STEPS : RUN_STEPS).map((step) => t(step));
  const title = following
    ? t("Searching and finding companies")
    : scanning
      ? t("Finding companies")
      : t("AI is working");
  const bar = progress && progress.total > 0
    ? { label: progressLine(progress) ?? title, done: progress.done, total: progress.total }
    : null;
  const earlyCount = progress?.stage === "directory" ? (progress.found ?? 0) : 0;
  const canSearchEarly =
    running && scanning && earlySearch && progress?.stage === "directory" && earlyCount >= 10;

  return (
    <ProgressPanel
      open={running}
      title={title}
      steps={steps}
      detail={detail}
      activeStep={stage ? (STAGE_INDEX[phaseKey][stage] ?? 0) : 0}
      note={note}
      foot={`${t("Keep this tab open; the run stops when it closes.")} ${t("Completed batches are saved; the next search continues from there.")}`}
      onStop={cancel}
      progress={bar}
      companies={foundCompanies}
      action={
        canSearchEarly ? (
          <button type="button" className="primary early-search" onClick={requestEarlySearch}>
            {t("Search the {count} companies found so far", { count: earlyCount })}
          </button>
        ) : null
      }
    />
  );
}
