import { useEffect, useState } from "react";
import { useDecisions, useRestoreAll } from "../../hooks/useDecisions.ts";
import { HiddenRow } from "./HiddenRow.tsx";
import { useI18n } from "../../i18n/index.ts";
import { Dialog } from "../Dialog.tsx";

/** Every posting the user has labelled, with a way back. */
export function HiddenPanel() {
  const decisions = useDecisions();
  const restoreAll = useRestoreAll();
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [confirming, setConfirming] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    if (!query.trim()) {
      setTerm("");
      return;
    }
    const timer = setTimeout(() => setTerm(query.trim().slice(0, 120)), 200);
    return () => clearTimeout(timer);
  }, [query]);

  const searched = useDecisions(term);
  const hidden = decisions.data?.decisions ?? [];
  // A convenience, not a feature to fail on: no data, no panel.
  if (!hidden.length) return null;

  const shown = term ? (searched.data?.decisions ?? hidden) : hidden;

  const onRestoreAll = () => {
    const count = hidden.length;
    setConfirming(false);
    restoreAll.mutate(count);
  };

  return (
    <details className="hidden-jobs" id="hiddenBox">
      <summary id="hiddenSummary">{t("{count} hidden", { count: hidden.length })}</summary>
      <div className="hidden-tools">
        <input
          id="hiddenSearch"
          type="search"
          placeholder={t("Search title, skills or company")}
          aria-label={t("Search hidden jobs")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className="ghost" onClick={() => setConfirming(true)}>
          {t("Restore all")}
        </button>
      </div>
      <div id="hiddenList">
        {shown.map((entry) => (
          <HiddenRow key={entry.jobId} entry={entry} />
        ))}
        {!shown.length && (
          <div className="hidden-empty">
            {term ? t("No hidden job matches that search.") : t("Nothing hidden.")}
          </div>
        )}
      </div>
      {confirming && (
        <Dialog
          onClose={() => setConfirming(false)}
          className="onboarding confirm"
          labelledBy="restore-title"
        >
          <h2 id="restore-title">
            {t("Restore all {count} hidden postings? This clears their Applied and Skipped labels.", {
              count: hidden.length,
            })}
          </h2>
          <div className="onboarding-actions">
            <span className="onboarding-progress" />
            <div className="inline">
              <button type="button" className="ghost" onClick={() => setConfirming(false)}>
                {t("Cancel")}
              </button>
              <button type="button" className="danger" onClick={onRestoreAll}>
                {t("Restore all")}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </details>
  );
}
