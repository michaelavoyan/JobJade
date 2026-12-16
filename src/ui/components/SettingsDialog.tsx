import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { useRunStream } from "../hooks/useRunStream.ts";
import { keys } from "../state/queries.ts";
import { describeDiscovery } from "./RunControls.tsx";
import { usePrivacyStore } from "../state/privacy.ts";
import { useTermsStore } from "../state/terms.ts";
import { useSupportStore } from "../state/support.ts";
import { useGuideStore } from "../state/guide.ts";
import { useThemeStore, type Theme } from "../theme.ts";
import { ResetDialog } from "./ResetDialog.tsx";
import { SettingsFields } from "./SettingsPanel.tsx";
import { useDialogFocus, useEscapeKey } from "../hooks/useDialogFocus.ts";
import { platformList } from "./platforms.ts";
import { useI18n } from "../i18n/index.ts";

function ImportConfirmDialog({
  file,
  onCancel,
  onConfirm,
}: {
  file: File;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const panel = useDialogFocus<HTMLDivElement>();
  const { t } = useI18n();
  return (
    <div
      className="onboarding-backdrop nested"
      onClick={(event) => {
        event.stopPropagation();
        onCancel();
      }}
    >
      <div
        className="onboarding confirm"
        tabIndex={-1}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="import-title">{t("Replace all data?")}</h2>
        <div className="onboarding-body">
          <p>
            {t("Importing {file} replaces everything in this browser: the CV, the job history, scores, decisions, keys and settings.", { file: file.name })}
          </p>
          <p>
            <strong>{t("Your current data will be gone.")}</strong>{" "}
            {t("Export first from Settings if you want a copy.")}
          </p>
        </div>
        <div className="onboarding-actions">
          <span className="onboarding-progress" />
          <div className="inline">
            <button type="button" className="ghost" onClick={onCancel}>
              {t("Cancel")}
            </button>
            <button type="button" className="danger" onClick={onConfirm}>
              {t("Replace data")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * One settings surface for both key modes: the keys when this build has them,
 * the data in either case, and the tour. Owner mode explains that the site
 * supplies the keys instead of hiding the section.
 */
export function SettingsDialog({
  onClose,
  ownerMode,
  supportUrl,
}: {
  onClose: () => void;
  ownerMode?: boolean;
  supportUrl?: string;
}) {
  const panel = useDialogFocus<HTMLDivElement>();
  const { t } = useI18n();
  const importInput = useRef<HTMLInputElement>(null);
  const openPrivacy = usePrivacyStore((store) => store.open);
  const openTerms = useTermsStore((store) => store.open);
  const openSupport = useSupportStore((store) => store.open);
  const openGuide = useGuideStore((store) => store.open);
  const [busy, setBusy] = useState<"export" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [pendingImport, setPendingImport] = useState<File | null>(null);
  const [saveStatus, setSaveStatus] = useState("");
  const state = useQuery({ queryKey: keys.state, queryFn: api.getState });
  const { run, status } = useRunStream();
  const searching = status === "running";
  const canDiscover = Boolean(state.data?.discovery.configured);
  const theme = useThemeStore((store) => store.theme);
  const setTheme = useThemeStore((store) => store.set);
  const sources = state.data?.sources ?? [];
  const platforms = platformList(sources);
  const boards = state.data?.boards ?? 0;

  useEscapeKey(() => {
    if (resetting) return;
    if (pendingImport) {
      setPendingImport(null);
      return;
    }
    onClose();
  });

  const exportData = async () => {
    setBusy("export");
    setError(null);
    try {
      const blob = await api.exportData();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "jobjade-backup.zip";
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError((reason as Error).message || "could not export");
    } finally {
      setBusy(null);
    }
  };

  const confirmImport = async () => {
    const file = pendingImport;
    if (!file) return;
    setPendingImport(null);
    setBusy("import");
    setError(null);
    try {
      await api.importData(file);
      // A fresh navigation drops the old Matches view and its address filters.
      const clean = window.location.pathname;
      window.history.replaceState(null, "", clean);
      window.location.replace(clean);
    } catch (reason) {
      setError((reason as Error).message || "could not import that file");
      setBusy(null);
    }
  };

  return (
    <div className="onboarding-backdrop" onClick={onClose}>
      <div
        className="onboarding settings-dialog"
        tabIndex={-1}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="settings-title">{t("Settings")}</h2>
        <div className="onboarding-body settings-body">
          {!ownerMode && (
            <>
              <h3>{t("Model and search")}</h3>
              <SettingsFields onStatus={setSaveStatus} />
            </>
          )}

          <h3>{t("Companies")}</h3>
          <p className="note">
            {state.data
              ? t("{boards} companies in the directory. JobJade checks {count} platforms: {platforms}.", {
                  boards: boards.toLocaleString(),
                  count: sources.length,
                  platforms,
                })
              : t("Loading the directory…")}
          </p>
          <div className="data-actions">
            <button
              type="button"
              className="ghost"
              disabled={searching || !canDiscover}
              onClick={() => {
                onClose();
                run(
                  "/api/run?action=scan",
                  "Refreshing the company list…",
                  describeDiscovery,
                );
              }}
            >
              {searching ? t("Searching…") : t("Refresh company list")}
            </button>
          </div>
          {canDiscover ? (
            <p className="note">
              {t("A full sweep searches each city in the market on every platform with your search key — about 15 minutes — and keeps companies that have open roles in your field.")}
            </p>
          ) : (
            <p className="note">{t("Add a search key above to sweep for more companies.")}</p>
          )}

          <h3>{t("Appearance")}</h3>
          <div className="theme-choices" role="radiogroup" aria-label={t("Appearance")}>
            {(
              [
                ["system", t("System")],
                ["light", t("Light")],
                ["dark", t("Dark")],
              ] as [Theme, string][]
            ).map(([value, label]) => (
              <label key={value} className="theme-choice">
                <input
                  type="radio"
                  name="appearance"
                  value={value}
                  checked={theme === value}
                  onChange={() => setTheme(value)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <h3>{t("Your data")}</h3>
          <p className="note">
            {t("Everything JobJade knows lives in this browser. A copy is the only backup; starting over deletes the rest.")}
          </p>
          {error && <p className="bad">{error}</p>}
          <div className="data-actions">
            <button
              type="button"
              className="ghost"
              disabled={busy !== null}
              onClick={() => void exportData()}
            >
              {busy === "export" ? t("Exporting…") : t("Export data")}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={busy !== null}
              onClick={() => importInput.current?.click()}
            >
              {busy === "import" ? t("Importing…") : t("Import data")}
            </button>
            <button
              type="button"
              className="ghost quiet-danger"
              disabled={busy !== null || searching}
              title={searching ? t("Stop the run before clearing data") : undefined}
              onClick={() => setResetting(true)}
            >
              {t("Clear data")}
            </button>
          </div>
          {searching && <p className="note">{t("Stop the run before clearing data.")}</p>}
          <input
            ref={importInput}
            type="file"
            accept=".zip,application/zip"
            aria-label={t("Import data file")}
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) setPendingImport(file);
            }}
          />

          <h3>{t("About")}</h3>
          <div className="data-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                onClose();
                openGuide();
              }}
            >
              {t("How it works")}
            </button>
            <button type="button" className="ghost" onClick={openPrivacy}>
              {t("Privacy notice")}
            </button>
            <button type="button" className="ghost" onClick={openTerms}>
              {t("Terms of use")}
            </button>
            {supportUrl ? (
              <button type="button" className="ghost" onClick={openSupport}>
                {t("Support JobJade")}
              </button>
            ) : null}
          </div>
        </div>
        <div className="onboarding-actions settings-actions">
          <span className="onboarding-progress settings-status" role="status">
            {saveStatus}
          </span>
          <button type="button" className="primary" onClick={onClose}>
            {t("Close")}
          </button>
        </div>
      </div>
      {resetting && <ResetDialog running={searching} onClose={() => setResetting(false)} />}
      {pendingImport && (
        <ImportConfirmDialog
          file={pendingImport}
          onCancel={() => setPendingImport(null)}
          onConfirm={() => void confirmImport()}
        />
      )}
    </div>
  );
}
