import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { parseEnv } from "../env.ts";
import { keys } from "../state/queries.ts";
import { useI18n } from "../i18n/index.ts";

/**
 * Keys belong to the person using the page. They are stored in this browser
 * and sent only to the provider the user chooses; no JobJade server sees them.
 */
export function SettingsFields({ onStatus }: { onStatus?: (text: string) => void } = {}) {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const save = useMutation({
    mutationFn: api.saveSettings,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      void queryClient.invalidateQueries({ queryKey: keys.state });
    },
  });

  const current = settings.data;
  const envInput = useRef<HTMLInputElement>(null);
  const [envNote, setEnvNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [provider, setProvider] = useState<string>(current?.provider ?? "deepseek");
  const [model, setModel] = useState(current?.model ?? "");
  const [llmKey, setLlmKey] = useState("");
  const [searchProvider, setSearchProvider] = useState<string>(current?.searchProvider ?? "serper");
  const [searchKey, setSearchKey] = useState("");
  const [googleCx, setGoogleCx] = useState(current?.googleCx ?? "");
  const [showLlm, setShowLlm] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const initialised = useRef(false);

  useEffect(() => {
    if (!onStatus) return;
    if (save.isPending) onStatus(t("Saving…"));
    else if (save.isSuccess) onStatus(t("Saved"));
    else if (save.isError) onStatus("");
  }, [onStatus, save.isPending, save.isSuccess, save.isError, t]);

  // Only seed the fields once. A save invalidates the settings query; resetting
  // on every refetch would overwrite a value the user is still typing.
  useEffect(() => {
    if (!current || initialised.current) return;
    initialised.current = true;
    setProvider(current.provider ?? "deepseek");
    setModel(current.model ?? "");
    setSearchProvider(current.searchProvider ?? "serper");
    setGoogleCx(current.googleCx ?? "");
  }, [current]);

  const importEnv = async (file: File) => {
    const result = parseEnv(await file.text());
    if (!result.used.length) {
      setEnvNote({ text: t("No usable keys or model found in that .env file."), bad: true });
      return;
    }
    if (result.settings.provider) setProvider(result.settings.provider);
    if (result.settings.model) setModel(result.settings.model);
    if (result.settings.searchProvider) setSearchProvider(result.settings.searchProvider);
    if (result.settings.googleCx) setGoogleCx(result.settings.googleCx);
    save.mutate(result.settings, {
      onSuccess: () =>
        setEnvNote({
          text:
            t("Imported {used}.", { used: result.used.join(", ") }) +
            (result.warnings.length ? ` ${result.warnings.join(" ")}` : ""),
        }),
    });
  };

  const persist = (overrides: Record<string, string> = {}) => {
    const payload = {
      provider,
      model,
      ...(llmKey ? { llmKey } : {}),
      searchProvider,
      ...(searchKey ? { searchKey } : {}),
      ...(searchProvider === "google" ? { googleCx } : {}),
      ...overrides,
    };
    save.mutate(payload, {
      onSuccess: () => {
        if (payload.llmKey) setLlmKey("");
        if (payload.searchKey) setSearchKey("");
      },
    });
  };

  return (
    <>
      <div className="settings-grid">
        <div className="field">
          <label htmlFor="provider">{t("AI provider")}</label>
          <select
            id="provider"
            value={provider}
            onChange={(event) => {
              setProvider(event.target.value);
              persist({ provider: event.target.value });
            }}
          >
            <option value="deepseek">DeepSeek</option>
            <option value="openai">OpenAI</option>
            <option value="anthropic">Anthropic</option>
            <option value="opencode">OpenCode Go</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="model">{t("Model")}</label>
          <input
            id="model"
            type="text"
            aria-label={t("Model")}
            placeholder={t("e.g. deepseek-chat")}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            onBlur={(event) => persist({ model: event.target.value })}
          />
        </div>

        <div className="field span-2">
          <div className="field-head">
            <label htmlFor="llmKey">{t("AI key")}</label>
            <span className="field-tools">
              {current?.hasLlmKey ? <span className="field-badge">{t("Saved")}</span> : null}
              <button
                type="button"
                className="link-button"
                aria-label={showLlm ? t("Hide AI key") : t("Show AI key")}
                aria-pressed={showLlm}
                onClick={() => setShowLlm((value) => !value)}
              >
                {showLlm ? t("Hide") : t("Show")}
              </button>
            </span>
          </div>
          <input
            id="llmKey"
            type={showLlm ? "text" : "password"}
            aria-label={t("AI key")}
            placeholder={current?.hasLlmKey ? t("Leave blank to keep the saved key") : t("Paste your API key")}
            value={llmKey}
            onChange={(event) => setLlmKey(event.target.value)}
            onBlur={(event) => {
              if (event.target.value) persist({ llmKey: event.target.value });
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="searchProvider">{t("Search provider")}</label>
          <select
            id="searchProvider"
            value={searchProvider}
            onChange={(event) => {
              setSearchProvider(event.target.value);
              persist({ searchProvider: event.target.value });
            }}
          >
            <option value="serper">Serper</option>
            <option value="google">Google CSE</option>
          </select>
        </div>
        <div className="field">
          <div className="field-head">
            <label htmlFor="searchKey">{t("Search key")}</label>
            <span className="field-tools">
              {current?.hasSearchKey ? <span className="field-badge">{t("Saved")}</span> : null}
              <button
                type="button"
                className="link-button"
                aria-label={showSearch ? t("Hide search key") : t("Show search key")}
                aria-pressed={showSearch}
                onClick={() => setShowSearch((value) => !value)}
              >
                {showSearch ? t("Hide") : t("Show")}
              </button>
            </span>
          </div>
          <input
            id="searchKey"
            type={showSearch ? "text" : "password"}
            aria-label={t("Search key")}
            placeholder={current?.hasSearchKey ? t("Leave blank to keep the saved key") : t("Paste search key")}
            value={searchKey}
            onChange={(event) => setSearchKey(event.target.value)}
            onBlur={(event) => {
              if (event.target.value) persist({ searchKey: event.target.value });
            }}
          />
        </div>

        {searchProvider === "google" && (
          <div className="field span-2">
            <label htmlFor="googleCx">{t("Google CSE id")}</label>
            <input
              id="googleCx"
              type="text"
              aria-label={t("Google CSE id")}
              placeholder={t("Search engine id (cx)")}
              value={googleCx}
              onChange={(event) => setGoogleCx(event.target.value)}
              onBlur={(event) => persist({ googleCx: event.target.value })}
            />
          </div>
        )}
      </div>

      <div className="inline settings-import">
        <button type="button" className="ghost" onClick={() => envInput.current?.click()}>
          {t("Import .env")}
        </button>
        <span className="note">{t("Fill the model and keys from a .env file.")}</span>
        <input
          ref={envInput}
          type="file"
          aria-label="Import .env file"
          hidden
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) await importEnv(file);
          }}
        />
      </div>
      {envNote && <p className={"note" + (envNote.bad ? " bad" : "")}>{envNote.text}</p>}
      <p className="note">
        {t("Keys stay in this browser and go only to the provider you choose. Clearing site data removes them.")}
      </p>
      {save.isError && <p className="note bad">{(save.error as Error).message}</p>}
    </>
  );
}
