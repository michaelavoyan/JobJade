import { useRunStream } from "../hooks/useRunStream.ts";
import { useRunStore } from "../state/run.ts";
import { ProgressPanel } from "./ProgressPanel.tsx";
import { progressLine, stageLine } from "./progressText.ts";
import { useDebugStore } from "../state/debug.ts";
import { useElapsed } from "../hooks/useElapsed.ts";
import { useI18n } from "../i18n/index.ts";

const RUN_STEPS = [
  "Plan the search",
  "Collect postings",
  "Score every posting",
  "Write the digest",
];

const SCAN_STEPS = ["Plan the search", "Check the company list", "Search the market"];

/** The early search does the sweep and the scoring in one run. */
const FOLLOW_STEPS = [
  "Search the companies found",
  "Keep finding companies",
  "Prepare scoring",
  "Score the new postings",
];

/** The engine names its stage; the panel maps the name to a step. */
const STAGE_INDEX: Record<string, number> = {
  plan: 0,
  existing: 0,
  directory: 1,
  sweep: 1,
  collect: 1,
  discovery: 1,
  prepare: 2,
  score: 3,
  digest: 3,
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
  const steps = (following ? FOLLOW_STEPS : scanning ? SCAN_STEPS : RUN_STEPS).map((step) => t(step));

  return (
    <ProgressPanel
      open={running}
      title={
        following
          ? t("Searching and finding companies")
          : scanning
            ? t("Finding companies")
            : t("AI is working")
      }
      steps={steps}
      detail={detail}
      activeStep={stage ? (STAGE_INDEX[stage] ?? 0) : 0}
      note={note}
      foot={t("Keep this tab open; the run stops when it closes.")}
      onStop={cancel}
    />
  );
}
