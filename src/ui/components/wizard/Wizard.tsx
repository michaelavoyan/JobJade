import { useQuery } from "@tanstack/react-query";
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
  const state = useQuery({ queryKey: keys.state, queryFn: api.getState });
  const hasCv = Boolean(state.data?.profile?.cvFile);

  if (state.isPending) return <WizardLoading />;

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
