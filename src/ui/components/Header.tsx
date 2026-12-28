import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { keys } from "../state/queries.ts";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { useSupportStore } from "../state/support.ts";
import { useI18n } from "../i18n/index.ts";
import { LanguageMenu } from "./LanguageMenu.tsx";
import { BrandMark } from "./BrandMark.tsx";
import { LoadingBar } from "./Loading.tsx";
import { SupportHeart } from "./SupportHeart.tsx";

export function Header({
  settingsOn = true,
  supportUrl,
}: {
  settingsOn?: boolean;
  supportUrl?: string;
}) {
  const state = useQuery({
    queryKey: keys.state,
    queryFn: ({ signal }) => api.getState(signal),
    refetchInterval: 20_000,
  });

  const [showSettings, setShowSettings] = useState(false);
  const openSupport = useSupportStore((store) => store.open);
  const { t } = useI18n();
  const data = state.data;
  const file = data?.profile?.cvFile ?? "";
  const subtitle = !data
    ? t("find your next role")
    : data.profile
      ? file
        ? t("CV: {file}", { file })
        : t("CV loaded")
      : t("find your next role");

  return (
    <header>
      <div className="brand">
        <span className="mark"><BrandMark /></span>
        <div>
          <h1>JobJade</h1>
          <p id="subtitle" aria-busy={state.isPending}>
            {state.isPending ? (
              <LoadingBar width={150} height={10} />
            ) : (
              subtitle
            )}
          </p>
        </div>
      </div>
      <div className="header-actions">
        <div className="pills" id="pills">
          {data && !data.llm.configured && (
            <span className="pill bad">
              <b>{t("Scoring is off")}</b> — {t("add an API key in Settings")}
            </span>
          )}
          {data?.configError && (
            <span className="pill bad">
              {t("Configuration error: {error}", { error: data.configError })}
            </span>
          )}
          {state.isError && (
            <span className="pill bad">{t("Could not reach the server — is it running?")}</span>
          )}
        </div>
        {supportUrl ? (
          <button
            type="button"
            className="ghost support-button"
            onClick={openSupport}
          >
            <SupportHeart />
            <span>{t("Support")}</span>
          </button>
        ) : null}
        <LanguageMenu />
        <button type="button" className="ghost" onClick={() => setShowSettings(true)}>
          {t("Settings")}
        </button>
      </div>
      {showSettings && (
        <SettingsDialog
          ownerMode={!settingsOn}
          supportUrl={supportUrl}
          onClose={() => setShowSettings(false)}
        />
      )}
    </header>
  );
}
