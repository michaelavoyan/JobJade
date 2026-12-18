import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { keys } from "../../state/queries.ts";
import { useI18n } from "../../i18n/index.ts";

/** The three steps before the first search; one line each, scannable. */
export function SetupSteps({ sources }: { sources: { label: string }[] }) {
  const { t } = useI18n();
  const count = sources.length;
  const platforms = count ? t(" across {count} platforms", { count }) : "";
  return (
    <ol className="next-steps">
      <li>
        <span className="next-num" aria-hidden="true">
          1
        </span>
        <div>
          <strong>{t("Read your CV.")}</strong>
          <p>{t("JobJade takes the roles and level from it.")}</p>
        </div>
      </li>
      <li>
        <span className="next-num" aria-hidden="true">
          2
        </span>
        <div>
          <strong>{t("Get your company list.")}</strong>
          <p>
            {t("JobJade keeps a directory of companies hiring{platforms}, updated every night. Your first search usually starts right away; if no directory is ready yet, JobJade finds the companies first and continues automatically. Later searches reuse the saved list.", { platforms })}
          </p>
        </div>
      </li>
      <li>
        <span className="next-num" aria-hidden="true">
          3
        </span>
        <div>
          <strong>{t("Search and score.")}</strong>
          <p>
            {t("Every later search reuses the saved list, scores its open postings against your CV and lists the best fits first — much faster.")}
          </p>
        </div>
      </li>
    </ol>
  );
}

/**
 * The state before a CV. The drop zone is the only action, so this says what the
 * upload buys instead of a disabled button with a footnote. The steps are not
 * repeated after the CV: that panel states the wait once, then starts.
 */
export function HowItWorks() {
  const state = useQuery({ queryKey: keys.state, queryFn: api.getState });
  const { t } = useI18n();
  return (
    <div className="step what-next">
      <h2>{t("What happens next")}</h2>
      <SetupSteps sources={state.data?.sources ?? []} />
      <p className="note">
        {t("The field and the roles come from your CV. The country starts at this site's default and you can change it. Your CV stays in this browser; the privacy notice explains what each feature sends.")}
      </p>
    </div>
  );
}
