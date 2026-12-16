import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { keys } from "../../state/queries.ts";
import { useDebugStore } from "../../state/debug.ts";
import { useI18n } from "../../i18n/index.ts";

/** The target is planned from the CV; there is nothing to choose here. */
export function FieldStep() {
  const state = useQuery({ queryKey: keys.state, queryFn: api.getState });
  const plan = state.data?.plan;
  const error = state.data?.planError;
  const debug = useDebugStore((store) => store.debug);
  const { t } = useI18n();

  // The plan's field, tracks and exclusions are diagnostics. Without them the
  // step has nothing to say; the plan error is for the user and stays.
  if (!debug && !error) return null;

  return (
    <div className="step">
      <h2>{t("What")}</h2>
      {debug && (plan ? (
        <>
          <p>
            <strong>{plan.field}</strong>
          </p>
          <p className="note">
            {t("Tracks: {tracks}", { tracks: plan.tracks.map((track) => track.label).join(" · ") })}
          </p>
          <details className="plan-exclusions">
            <summary>{t("Field exclusions ({count})", { count: plan.exclusions.length })}</summary>
            <p className="note">{plan.exclusions.join(" · ")}</p>
          </details>
        </>
      ) : (
        <p className="note">
          {state.data?.profile
            ? t("The target is planned when you run.")
            : t("Add your CV; the search target and its tracks are derived from it.")}
        </p>
      ))}
      {error && <p className="note bad">{t("Last plan attempt: {error}", { error })}</p>}
    </div>
  );
}
