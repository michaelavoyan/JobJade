import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { keys } from "../state/queries.ts";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { useSupportStore } from "../state/support.ts";
import { useI18n } from "../i18n/index.ts";
import { LanguageMenu } from "./LanguageMenu.tsx";
import { ThemeMenu } from "./ThemeMenu.tsx";
import { BrandMark } from "./BrandMark.tsx";
import { LoadingBar } from "./Loading.tsx";

export function Header({
  settingsOn = true,
  supportUrl,
}: {
  settingsOn?: boolean;
  supportUrl?: string;
}) {
  const state = useQuery({
    queryKey: keys.state,
    queryFn: api.getState,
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
      : t("add your CV to begin");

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
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <defs>
                <linearGradient id="support-heart-gradient" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#8ff2d2" />
                  <stop offset="1" stopColor="#1fb58c" />
                </linearGradient>
              </defs>
              <path
                fill="url(#support-heart-gradient)"
                d="M12 20.6C12 20.6 3.2 15 3.2 8.9C3.2 5.9 5.5 3.7 8.1 3.7C9.8 3.7 11.3 4.6 12 6C12.7 4.6 14.2 3.7 15.9 3.7C18.5 3.7 20.8 5.9 20.8 8.9C20.8 15 12 20.6 12 20.6Z"
              />
            </svg>
            <span>{t("Support")}</span>
          </button>
        ) : null}
        <ThemeMenu />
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
