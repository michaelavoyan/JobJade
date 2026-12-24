import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { useDebugStore } from "../state/debug.ts";
import { useRunStore } from "../state/run.ts";
import { useI18n } from "../i18n/index.ts";

const MIN_DESCRIPTION_CHARS = 200;
const MAX_DESCRIPTION_CHARS = 2000;
const DEFAULT_DESCRIPTION_CHARS = 1200;

/**
 * The engine's own search log, visible only to the owner diagnostics address.
 * It carries stage timings, per-source collection times and scoring batches,
 * plus the scoring description-length control so the owner can compare runs
 * locally. Kept below the page flow (not floating) so it can never block a
 * control.
 */
export function SearchDiagnostics() {
  const debug = useDebugStore((store) => store.debug);
  const logs = useRunStore((store) => store.logs);
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const save = useMutation({
    mutationFn: (descriptionChars: number) => api.saveSettings({ descriptionChars }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  const effective = settings.data?.descriptionChars ?? DEFAULT_DESCRIPTION_CHARS;
  const [chars, setChars] = useState(String(effective));
  const [savedValue, setSavedValue] = useState<number | null>(null);

  useEffect(() => {
    if (settings.data) setChars(String(effective));
  }, [settings.data, effective]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    setState("idle");
  }, [logs]);

  if (!debug) return null;

  const numeric = Number(chars);
  const valid =
    Number.isFinite(numeric) &&
    numeric >= MIN_DESCRIPTION_CHARS &&
    numeric <= MAX_DESCRIPTION_CHARS;
  const dirty = valid && Math.round(numeric) !== effective;
  const apply = () => {
    if (!valid) return;
    const value = Math.round(numeric);
    save.mutate(value, { onSuccess: () => setSavedValue(value) });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(logs.join("\n"));
      setState("copied");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 2_000);
    } catch {
      setState("failed");
    }
  };

  return (
    <details className="search-diagnostics" aria-label={t("Search diagnostics")}>
      <summary>{t("Search diagnostics")}</summary>
      <div className="search-diagnostics-controls">
        <label htmlFor="score-description-chars">{t("Description characters")}</label>
        <input
          id="score-description-chars"
          type="number"
          min={MIN_DESCRIPTION_CHARS}
          max={MAX_DESCRIPTION_CHARS}
          step={100}
          value={chars}
          onChange={(event) => setChars(event.target.value)}
        />
        <button
          type="button"
          className="ghost"
          disabled={!dirty || save.isPending}
          onClick={apply}
        >
          {!dirty && savedValue !== null && savedValue === effective ? t("Saved") : t("Apply")}
        </button>
      </div>
      {logs.length ? (
        <>
          <div className="search-diagnostics-actions">
            <button type="button" className="ghost" onClick={() => void copy()}>
              {state === "copied" ? t("Copied") : state === "failed" ? t("Copy failed") : t("Copy logs")}
            </button>
          </div>
          <pre>{logs.join("\n")}</pre>
        </>
      ) : null}
    </details>
  );
}
