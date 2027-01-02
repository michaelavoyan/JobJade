import { useState } from "react";
import { useDecisions, useRestoreAll } from "../../hooks/useDecisions.ts";
import { useDebouncedValue } from "../../hooks/useDebouncedValue.ts";
import { HiddenRow } from "./HiddenRow.tsx";
import { useI18n } from "../../i18n/index.ts";
import { Dialog } from "../Dialog.tsx";
import { DECISION_QUERY_MAX_LENGTH, normalizeDecisionQuery } from "../../../shared/search.ts";

/** Every posting the user has labelled, with a way back. */
export function HiddenPanel() {
  const decisions = useDecisions();
  const restoreAll = useRestoreAll();
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState(false);
  const { t } = useI18n();
  const term = normalizeDecisionQuery(useDebouncedValue(query, 200));
  const searched = useDecisions(term);
  const hidden = decisions.data?.decisions ?? [];
  // A convenience, not a feature to fail on: no data, no panel.
  if (!hidden.length) return null;

  const searchFailed = Boolean(term && searched.isError);
  const searchPending = Boolean(term && searched.isPending);
  const shown = term
    ? searchFailed || searchPending
      ? []
      : (searched.data?.decisions ?? [])
    : hidden;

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
          maxLength={DECISION_QUERY_MAX_LENGTH}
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
            {searchFailed
              ? t("Could not reach the server. Is it still running?")
              : searchPending
                ? t("Searching…")
                : term
                  ? t("No hidden job matches that search.")
                  : t("Nothing hidden.")}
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
