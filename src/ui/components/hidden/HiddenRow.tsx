import { useEffect, useState } from "react";
import { STAGES, type Decision, type DecisionMatch, type Stage } from "../../../shared/api.ts";
import { useChangeStage, useRestoreDecision } from "../../hooks/useDecisions.ts";
import { useI18n } from "../../i18n/index.ts";
import { MatchedText } from "./MatchedText.tsx";

export function HiddenRow({
  entry,
  matches = [],
}: {
  entry: Decision;
  matches?: readonly DecisionMatch[];
}) {
  const changeStage = useChangeStage();
  const restore = useRestoreDecision();
  const { t } = useI18n();
  // Bound locally so the choice shows immediately; the server's data still wins
  // when it comes back.
  const [stage, setStage] = useState<Stage>(entry.label);

  useEffect(() => setStage(entry.label), [entry.label]);

  const titleMatch = matches.find((match) => match.field === "title");
  const companyMatch = matches.find((match) => match.field === "company");
  const contexts = matches.filter(
    (match) => match.field !== "title" && match.field !== "company",
  );

  return (
    <div className="hidden-row">
      {/* A decision is a stage, not a boolean: the funnel is only real if the
          stage can move after the first click. */}
      <select
        className="hidden-stage-select"
        aria-label={t("Stage for this posting")}
        value={stage}
        onChange={(event) => {
          const next = event.target.value as Stage;
          setStage(next);
          void changeStage.mutateAsync({ jobId: entry.jobId, label: next }).catch(() => {
            setStage(entry.label);
          });
        }}
      >
        {STAGES.map((value) => (
          <option key={value} value={value}>
            {t(value)}
          </option>
        ))}
      </select>

      <span className="hidden-title">
        {companyMatch ? <MatchedText segments={companyMatch.segments} /> : entry.company || "—"}
        {" — "}
        {titleMatch ? <MatchedText segments={titleMatch.segments} /> : entry.title || entry.jobId}
      </span>

      <button
        type="button"
        className="ghost"
        title={t("Returns it to the list and clears Applied/Skipped")}
        onClick={() => restore.mutate(entry.jobId)}
      >
        {t("Restore")}
      </button>

      {contexts.length > 0 && (
        <div className="hidden-context">
          {contexts.map((match) => {
            if (match.field === "stage") {
              return (
                <span className="hidden-context-item" key={match.field}>
                  <span className="hidden-context-label">{t("Stage:")}</span>{" "}
                  <mark>{t(entry.label)}</mark>
                </span>
              );
            }
            const label =
              match.field === "note"
                ? t("Your note:")
                : match.field === "location"
                  ? t("Location:")
                  : null;
            return (
              <span className="hidden-context-item" dir="auto" key={match.field}>
                {label && (
                  <>
                    <span className="hidden-context-label">{label}</span>{" "}
                  </>
                )}
                <MatchedText segments={match.segments} />
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
