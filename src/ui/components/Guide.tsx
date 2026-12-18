import { useDialogFocus, useEscapeKey } from "../hooks/useDialogFocus.ts";
import { useGuideStore } from "../state/guide.ts";
import { useI18n } from "../i18n/index.ts";

/**
 * The first-visit guide: what JobJade does, in four plain-language steps,
 * what stays in the browser, and how to get help if AI access is missing. It
 * can be reopened from the footer or Settings → About.
 */
function GuideDialog({ onClose }: { onClose: () => void }) {
  const panel = useDialogFocus<HTMLDivElement>();
  useEscapeKey(onClose);
  const { t } = useI18n();

  return (
    <div className="onboarding-backdrop" onClick={onClose}>
      <div
        className="onboarding guide"
        tabIndex={-1}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="guide-body">
          <p className="guide-kicker">{t("Welcome to JobJade")}</p>
          <h2 id="guide-title">{t("From CV to a short list")}</h2>
          <p className="guide-lede">
            {t("JobJade is your friendly AI job-search helper. Add your CV and it finds companies worth watching, scores their open jobs and explains what fits — so you can spend your time on the right roles.")}
          </p>
          <div className="guide-flow" aria-hidden="true">
            <span className="guide-flow-step">
              <span className="guide-flow-dot">1</span>
              <span className="guide-flow-label">{t("CV")}</span>
            </span>
            <span className="guide-flow-step">
              <span className="guide-flow-dot">2</span>
              <span className="guide-flow-label">{t("Country")}</span>
            </span>
            <span className="guide-flow-step">
              <span className="guide-flow-dot">3</span>
              <span className="guide-flow-label">{t("Companies")}</span>
            </span>
            <span className="guide-flow-step">
              <span className="guide-flow-dot">4</span>
              <span className="guide-flow-label">{t("Matches")}</span>
            </span>
          </div>
          <ol className="guide-steps">
            <li>
              <span className="guide-num" aria-hidden="true">
                1
              </span>
              <div>
                <strong>{t("Add your CV.")}</strong>{" "}
                {t("PDF, Word or Markdown. JobJade reads your field, level and roles from it. The file stays in this browser.")}
              </div>
            </li>
            <li>
              <span className="guide-num" aria-hidden="true">
                2
              </span>
              <div>
                <strong>{t("Choose where you want to work.")}</strong>{" "}
                {t("Pick your market and check the roles you're open to. You can change this later.")}
              </div>
            </li>
            <li>
              <span className="guide-num" aria-hidden="true">
                3
              </span>
              <div>
                <strong>{t("Find companies.")}</strong>{" "}
                {t("JobJade keeps a company directory updated every night, so your search usually starts right away. If no directory is ready yet, JobJade finds companies with open roles first and continues automatically. Keep this tab open while a run is in progress — later searches reuse the saved list.")}
              </div>
            </li>
            <li>
              <span className="guide-num" aria-hidden="true">
                4
              </span>
              <div>
                <strong>{t("Search, score and choose.")}</strong>{" "}
                {t("Open jobs get a fit score with reasons. Mark jobs Applied or Skipped and JobJade learns from your choices. You always decide what to apply to.")}
              </div>
            </li>
          </ol>
          <p className="guide-note">
            {t("Free, no account. Your CV, jobs and decisions stay in this browser. Scores are suggestions, not guarantees — check every posting before applying.")}
          </p>
        </div>
        <div className="onboarding-actions guide-actions">
          <span className="onboarding-progress" />
          <button type="button" className="primary" onClick={onClose}>
            {t("Get started")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function GuideGate() {
  const show = useGuideStore((store) => store.show);
  const close = useGuideStore((store) => store.close);
  if (!show) return null;
  return <GuideDialog onClose={close} />;
}
