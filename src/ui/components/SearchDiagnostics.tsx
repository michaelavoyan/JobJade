import { useDebugStore } from "../state/debug.ts";
import { useRunStore } from "../state/run.ts";
import { useI18n } from "../i18n/index.ts";

/**
 * The engine's own search log, visible only to the owner diagnostics address.
 * It carries stage timings, per-source collection times and scoring batches,
 * which is what identifies a slow search without opening browser devtools.
 */
export function SearchDiagnostics() {
  const debug = useDebugStore((store) => store.debug);
  const logs = useRunStore((store) => store.logs);
  const { t } = useI18n();
  if (!debug || !logs.length) return null;
  return (
    <aside className="search-diagnostics" aria-label={t("Search diagnostics")}>
      <h3>{t("Search diagnostics")}</h3>
      <pre>{logs.join("\n")}</pre>
    </aside>
  );
}
