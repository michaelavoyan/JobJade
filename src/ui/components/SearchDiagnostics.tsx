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
  if (!debug || !logs.length) return null;
  return (
    <details className="search-diagnostics" aria-label={t("Search diagnostics")}>
      <summary>{t("Search diagnostics")}</summary>
      <pre>{logs.join("\n")}</pre>
    </details>
  );
}
