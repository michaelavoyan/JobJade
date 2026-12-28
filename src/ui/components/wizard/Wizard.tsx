import { useQuery } from "@tanstack/react-query";
import { useI18n } from "../../i18n/index.ts";
import { api } from "../../api/client.ts";
import { keys } from "../../state/queries.ts";
import { SearchRun } from "../RunControls.tsx";
import { CvStep } from "./CvStep.tsx";
import { FieldStep } from "./FieldStep.tsx";
import { HowItWorks } from "./HowItWorks.tsx";
import { InterestsStep } from "./InterestsStep.tsx";
import { MarketStep } from "./MarketStep.tsx";
import { WizardLoading } from "../Loading.tsx";

/**
 * The things a search needs, in the order a person decides them. Settings live
 * behind the header's button, not in the flow of the search.
 *
 * Before a CV there is nothing to decide: the drop zone is the action, and the
 * country and interests wait because they are read from the CV.
 */
export function Wizard({ ownerMode = false }: { ownerMode?: boolean }) {
  const state = useQuery({ queryKey: keys.state, queryFn: ({ signal }) => api.getState(signal) });
  const { t } = useI18n();
  const hasCv = Boolean(state.data?.profile?.cvFile);

  if (state.isPending) return <WizardLoading />;

  if (state.isError) {
    return (
      <section className="wizard">
        <div className="step local-error" role="alert">
          <h2>{t("Could not open local storage")}</h2>
          <p className="note">
            {t("JobJade needs browser storage for its local database. Storage may be unavailable, full, or blocked in private browsing. Try a normal window, free up space, or use another browser.")}
          </p>
          <button type="button" className="primary" onClick={() => void state.refetch()}>
            {t("Try again")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="wizard">
      <CvStep />
      {hasCv ? (
        <>
          <FieldStep />
          <MarketStep />
          <InterestsStep />
          <SearchRun ownerMode={ownerMode} />
        </>
      ) : (
        <HowItWorks />
      )}
    </section>
  );
}
