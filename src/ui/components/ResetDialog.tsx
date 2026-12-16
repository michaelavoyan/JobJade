import { useState } from "react";
import { useDialogFocus, useEscapeKey } from "../hooks/useDialogFocus.ts";
import { api } from "../api/client.ts";
import { useI18n } from "../i18n/index.ts";

/**
 * A destructive action needs its own dialog: "clear" must not be one stray
 * click in the footer, and the text must say what will be gone.
 */
export function ResetDialog({
  onClose,
  running = false,
}: {
  onClose: () => void;
  running?: boolean;
}) {
  const panel = useDialogFocus<HTMLDivElement>();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeKey(() => {
    if (!busy) onClose();
  });

  const clear = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.reset();
      // Filters live in the address; clearing data must reset them too. A
      // fresh navigation (not reload) drops the old view, its form state and
      // its in-memory database on every browser.
      const clean = window.location.pathname;
      window.history.replaceState(null, "", clean);
      window.location.replace(clean);
    } catch (reason) {
      setError((reason as Error).message || t("could not clear this browser"));
      setBusy(false);
    }
  };

  return (
    <div
      className="onboarding-backdrop nested"
      onClick={(event) => {
        event.stopPropagation();
        if (!busy) onClose();
      }}
    >
      <div
        className="onboarding reset"
        tabIndex={-1}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-title"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="reset-title">{t("Clear all data")}</h2>
        <div className="onboarding-body">
          <p>
            {t("This deletes everything this browser holds for JobJade: the CV, the job history, scores, decisions and notes, the keys, and every setting.")}
          </p>
          <p>
            <strong>{t("It cannot be undone.")}</strong>{" "}
            {t("Export first from Settings if you want a copy.")}
          </p>
          {running && (
            <p className="note">{t("A run is in progress. Stop it before clearing data.")}</p>
          )}
          {error && <p className="bad">{error}</p>}
        </div>
        <div className="onboarding-actions">
          <span className="onboarding-progress" />
          <div className="inline">
            <button type="button" className="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy || running}
              onClick={() => void clear()}
            >
              {busy ? t("Clearing…") : t("Clear everything")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
