import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { keys } from "../../state/queries.ts";
import { useI18n } from "../../i18n/index.ts";

/** The four pre-search steps, matching the guide popup and pipeline strip. */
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
          <strong>{t("Add your CV.")}</strong>
          <p>{t("PDF, Word or Markdown. JobJade reads your field, level and roles from it. The file stays in this browser.")}</p>
        </div>
      </li>
      <li>
        <span className="next-num" aria-hidden="true">
          2
        </span>
        <div>
          <strong>{t("Choose where you want to work.")}</strong>
          <p>{t("Pick your market and check the roles you're open to. You can change this later.")}</p>
        </div>
      </li>
      <li>
        <span className="next-num" aria-hidden="true">
          3
        </span>
        <div>
          <strong>{t("Find companies.")}</strong>
          <p>
            {t("JobJade keeps a directory of companies hiring{platforms}, updated every night. Your first search usually starts right away; if no directory is ready yet, JobJade finds the companies first and continues automatically. Later searches reuse the saved list.", { platforms })}
          </p>
        </div>
      </li>
      <li>
        <span className="next-num" aria-hidden="true">
          4
        </span>
        <div>
          <strong>{t("Search, score and choose.")}</strong>
          <p>{t("Open jobs get a fit score with reasons. Mark jobs Applied or Skipped and JobJade learns from your choices. You always decide what to apply to.")}</p>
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
