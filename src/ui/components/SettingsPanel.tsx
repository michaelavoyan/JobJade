import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { parseEnv, type EnvWarning } from "../../shared/env.ts";
import { keys } from "../state/queries.ts";
import { useI18n } from "../i18n/index.ts";
import {
  DEFAULT_LLM_PROVIDER,
  LLM_PROVIDER_DISPLAY_ORDER,
  LLM_PROVIDERS,
} from "../../shared/providers.ts";

/**
 * Keys belong to the person using the page. They are stored in this browser
 * and sent only to the provider the user chooses; no JobJade server sees them.
 */
export function SettingsFields({ onStatus }: { onStatus?: (text: string) => void } = {}) {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const settings = useQuery({ queryKey: keys.settings, queryFn: ({ signal }) => api.getSettings(signal) });
  const save = useMutation({
    mutationFn: (settings: { provider?: string; llmKey?: string; model?: string }) =>
      api.saveSettings(settings),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.settings });
      void queryClient.invalidateQueries({ queryKey: keys.state });
    },
  });

  const current = settings.data;
  const envInput = useRef<HTMLInputElement>(null);
  const [envNote, setEnvNote] = useState<
    | { kind: "empty" }
    | { kind: "imported"; used: string[]; warnings: EnvWarning[] }
    | null
  >(null);
  const [provider, setProvider] = useState<string>(current?.provider ?? DEFAULT_LLM_PROVIDER);
  const [model, setModel] = useState(current?.model ?? "");
  const [llmKey, setLlmKey] = useState("");
  const [showLlm, setShowLlm] = useState(false);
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
    setProvider(current.provider ?? DEFAULT_LLM_PROVIDER);
    setModel(current.model ?? "");
  }, [current]);

  const importEnv = async (file: File) => {
    const result = parseEnv(await file.text());
    if (!result.used.length) {
      setEnvNote({ kind: "empty" });
      return;
    }
    if (result.settings.provider) setProvider(result.settings.provider);
    if (result.settings.model) setModel(result.settings.model);
    save.mutate(result.settings, {
      onSuccess: () =>
        setEnvNote({ kind: "imported", used: result.used, warnings: result.warnings }),
    });
  };

  const persist = (overrides: Record<string, string> = {}) => {
    const payload = {
      provider,
      model,
      ...(llmKey ? { llmKey } : {}),
      ...overrides,
    };
    save.mutate(payload, {
      onSuccess: () => {
        if (payload.llmKey) setLlmKey("");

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
            {LLM_PROVIDER_DISPLAY_ORDER.map((id) => (
              <option key={id} value={id}>
                {LLM_PROVIDERS[id].label}
              </option>
            ))}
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

      </div>

      <div className="inline settings-import">
        <button type="button" className="ghost" onClick={() => envInput.current?.click()}>
          {t("Import .env")}
        </button>
        <span className="note">{t("Fill the model and keys from a .env file.")}</span>
        <input
          ref={envInput}
          type="file"
          aria-label={t("Import .env file")}
          hidden
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) await importEnv(file);
          }}
        />
      </div>
      {envNote && (
        <p className={"note" + (envNote.kind === "empty" ? " bad" : "")}>
          {envNote.kind === "empty"
            ? t("No usable keys or model found in that .env file.")
            : [
                t("Imported {used}.", { used: envNote.used.join(", ") }),
                ...envNote.warnings.map((warning) => t(warning.key, warning.vars)),
              ].join(" ")}
        </p>
      )}
      <p className="note">
        {t("Keys stay in this browser and go only to the provider you choose. Clearing site data removes them.")}
      </p>
      {save.isError && <p className="note bad">{(save.error as Error).message}</p>}
    </>
  );
}
