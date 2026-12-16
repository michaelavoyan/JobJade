import { useDialogFocus, useEscapeKey } from "../hooks/useDialogFocus.ts";
import { useGuideStore } from "../state/guide.ts";
import { useI18n } from "../i18n/index.ts";

/**
 * The first-visit guide: what JobJade does, in three steps, and what stays in
 * the browser. It can be reopened from the footer or Settings → About.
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
          <p className="guide-kicker">{t("How it works")}</p>
          <h2 id="guide-title">{t("From CV to a short list")}</h2>
          <p className="guide-lede">
            {t("JobJade finds companies that hire for your kind of role, scores their open postings against your CV, and puts the best fits first.")}
          </p>
          <ol className="guide-steps">
            <li>
              <span className="guide-num" aria-hidden="true">
                1
              </span>
              <div>
                <strong>{t("Add your CV.")}</strong>{" "}
                {t("JobJade reads your field, level and roles from it. The file stays in this browser.")}
              </div>
            </li>
            <li>
              <span className="guide-num" aria-hidden="true">
                2
              </span>
              <div>
                <strong>{t("Find companies.")}</strong>{" "}
                {t("It checks public company lists and job boards for companies that hire for those roles.")}
              </div>
            </li>
            <li>
              <span className="guide-num" aria-hidden="true">
                3
              </span>
              <div>
                <strong>{t("Search and score.")}</strong>{" "}
                {t("Open postings are scored against your CV, with the reason for each score. You decide what to apply to.")}
              </div>
            </li>
          </ol>
          <p className="guide-note">
            {t("Your CV, jobs and decisions stay in this browser. Only the text the model reads and your search queries go to the provider you configure.")}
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
