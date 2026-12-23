import { useEffect, useRef, useState } from "react";
import { useDebugStore } from "../state/debug.ts";
import { useRunStore } from "../state/run.ts";
import { useI18n } from "../i18n/index.ts";

/**
 * The engine's own search log, visible only to the owner diagnostics address.
 * It carries stage timings, per-source collection times and scoring batches,
 * which is what identifies a slow search without opening browser devtools.
 * Kept below the page flow (not floating) so it can never block a control.
 */
export function SearchDiagnostics() {
  const debug = useDebugStore((store) => store.debug);
  const logs = useRunStore((store) => store.logs);
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    setState("idle");
  }, [logs]);

  if (!debug || !logs.length) return null;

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
      <div className="search-diagnostics-actions">
        <button type="button" className="ghost" onClick={() => void copy()}>
          {state === "copied" ? t("Copied") : state === "failed" ? t("Copy failed") : t("Copy logs")}
        </button>
      </div>
      <pre>{logs.join("\n")}</pre>
    </details>
  );
}
