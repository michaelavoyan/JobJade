import type { ReactNode } from "react";
import type {
  LearningResponse,
  ShadowView,
  TrackCalibration,
} from "../../../shared/api.ts";
import { useLearning } from "../../hooks/useLearning.ts";
import { ConstraintRow } from "./ConstraintRow.tsx";
import { useI18n, tGlobal } from "../../i18n/index.ts";

function percent(value: number): string {
  return Math.round(value * 100) + "%";
}

/** Tracks weighted by how many decisions each one actually has. */
function medianText(
  tracks: TrackCalibration[],
  key: "appliedMedian" | "skippedMedian",
): number | null {
  const known = tracks
    .map((track) => ({ track, value: track[key] }))
    .filter((entry): entry is { track: TrackCalibration; value: number } =>
      typeof entry.value === "number",
    );
  if (!known.length) return null;
  const total = known.reduce(
    (sum, entry) => sum + entry.value * (entry.track.applied + entry.track.skipped),
    0,
  );
  const weight = known.reduce(
    (sum, entry) => sum + entry.track.applied + entry.track.skipped,
    0,
  );
  return Math.round(total / weight);
}

/**
 * What the page is allowed to claim from the user's own decisions. Every gate
 * is stated rather than glossed: two decisions are not a bar, and four pairs
 * are not a comparison.
 */
function comparisonText(shadow: ShadowView | null): string {
  if (!shadow) return "";
  const parts: string[] = [];
  const comparison = shadow.comparison;

  if (!comparison) {
    parts.push(
      tGlobal("Scored both ways on {labelled} labelled postings; needs {needed} before the two can be compared.", { labelled: shadow.labelled, needed: shadow.needed }),
    );
    return parts.join(" — ");
  }

  if (comparison.precision) {
    parts.push(
      tGlobal("Of your top {k} labelled postings, {learned} were ones you applied to ({baseline} without learning).", { k: comparison.precision.k, learned: percent(comparison.precision.learned), baseline: percent(comparison.precision.baseline) }),
    );
  }
  if (shadow.labelled < shadow.solidAt) {
    parts.push(
      tGlobal("direction only: {labelled} of the {solid} pairs a firm comparison needs.", { labelled: shadow.labelled, solid: shadow.solidAt }),
    );
  }
  if (comparison.aucLearned !== null) {
    parts.push(
      tGlobal("Applied jobs outrank skipped ones {learned} of the time", { learned: percent(comparison.aucLearned) }) +
        (comparison.interval
          ? ` (${tGlobal("95% range {low}–{high}", { low: percent(comparison.interval.low), high: percent(comparison.interval.high) })})`
          : "") +
        (comparison.aucBaseline !== null
          ? `, ${tGlobal("without learning {baseline}", { baseline: percent(comparison.aucBaseline) })}`
          : ""),
    );
    if (comparison.interval && comparison.interval.low <= 0.5) {
      parts.push(tGlobal("too early to call that an improvement."));
    }
  } else {
    parts.push(tGlobal("Scored both ways, but not enough labelled pairs to compare yet."));
  }
  return parts.join(" — ");
}

export function LearningPanel() {
  const learning = useLearning();
  const { t } = useI18n();
  const data: LearningResponse | undefined = learning.data;

  if (!data) return null;

  const proposed = data.constraints.filter((c) => c.status === "proposed");
  const confirmed = data.constraints.filter((c) => c.status === "confirmed");
  const labelled = data.applied + data.skipped;

  // No decisions and no proposals: there is nothing honest to show.
  if (!labelled && !proposed.length) return null;

  const appliedMedian = medianText(data.tracks, "appliedMedian");
  const skippedMedian = medianText(data.tracks, "skippedMedian");
  const enough = data.enoughLabels && appliedMedian !== null && skippedMedian !== null;

  const evidence: ReactNode[] = [];
  if (enough) {
    evidence.push(
      t("Your applications score around {applied}; the ones you skip around {skipped}.", { applied: appliedMedian, skipped: skippedMedian }),
    );
    if (data.suggestedMinScore !== null) {
      evidence.push(t("Your own decisions put the bar at about {score}.", { score: data.suggestedMinScore }));
    }
  } else {
    evidence.push(t("Not enough decisions yet to tell where your bar sits."));
  }
  if (data.preferences.length) {
    evidence.push(
      t("Roles you accept mention {terms} more often.", { terms: data.preferences.map((preference) => preference.term).join(", ") }),
    );
  }

  return (
    <section className="learning" id="learning">
      <h2>{t("Learning")}</h2>
      <p className="note" id="learningSummary">
        {t("{applied} applied · {skipped} skipped", { applied: data.applied, skipped: data.skipped })}
      </p>
      <p className="note" id="learningEvidence">
        {evidence.join(" ")}
      </p>
      <p className="note" id="learningComparison">
        {comparisonText(data.shadow)}
      </p>

      <div id="constraints">
        {proposed.map((constraint) => (
          <ConstraintRow
            key={constraint.id}
            constraint={constraint}
            actions={[
              { label: t("Keep"), status: "confirmed" },
              { label: t("Ignore"), status: "rejected" },
            ]}
          />
        ))}
        {/* Confirmed constraints change scoring, so they stay visible and
            removable: a wrong inference must never be permanent. */}
        {confirmed.map((constraint) => (
          <ConstraintRow
            key={constraint.id}
            constraint={constraint}
            actions={[{ label: t("Remove"), status: "rejected" }]}
          />
        ))}
      </div>
    </section>
  );
}
