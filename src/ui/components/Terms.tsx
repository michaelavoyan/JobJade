import { useDialogFocus } from "../hooks/useDialogFocus.ts";
import { useEffect } from "react";
import { useTermsStore } from "../state/terms.ts";
import { useI18n } from "../i18n/index.ts";

function TermsDialog({ onClose }: { onClose: () => void }) {
  const panel = useDialogFocus<HTMLDivElement>();
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const paragraphs = [
    t("Effective 16 December 2026. By using JobJade you accept these terms. If you do not accept them, do not use the site."),
    t("What this is. JobJade reads your CV, searches public job sources and scores postings with an AI model. A deterministic filter drops some postings before scoring — wrong location, plan exclusions, duplicates and below-floor pay — and records the reason. Scores and reasons are suggestions, not facts. The model can be wrong, incomplete or biased, and a filtered posting is not judged at all. You decide what to apply to; verify every posting and its requirements yourself."),
    t("No employment guarantee. The site does not promise interviews, offers or employment, and is not a recruiter, employment agency or legal adviser."),
    t("Eligibility. You must be at least 18 and able to enter a binding agreement."),
    t("Acceptable use. Do not use the site unlawfully, to scrape or overload third-party services, to bypass rate limits, or to offer it — or a modified version — as a competing hosted or managed service. In owner mode the site pays for model and search calls: fair use applies, and access may be rate-limited or blocked to prevent abuse."),
    t("Your data. Your CV, jobs and decisions stay in your browser; Clear data removes them and resets the view. You are responsible for exporting anything you want to keep. Text you choose to process is sent to the model and search providers, and public job boards and company directories are requested, as described in the privacy notice."),
    t("Support. The site may offer a voluntary support link. It is not a purchase, gives no credits, priority, extra feature or tax receipt, and does not affect access. The payment provider handles the payment under its own terms."),
    t("Third-party material. Job postings, career pages, models and search results belong to their owners and are governed by their terms. Links are provided as-is; JobJade does not control and is not responsible for them."),
    t("Intellectual property. The JobJade source is licensed under FSL-1.1-MIT; see the LICENSE file. Your CV and notes remain yours. Job postings remain their owners'."),
    t("Disclaimer and liability. The site is provided “as is”, without warranties to the extent permitted by law. To the extent permitted by law, Michael Avoyan is not liable for indirect, incidental or consequential loss, or for decisions you make from a score, a posting or a missing posting. Nothing here limits rights that consumer law does not allow to be limited."),
    t("Changes and law. These terms may change; the effective date above changes with them. They are governed by the laws of Israel, and the courts of Israel have jurisdiction, without affecting mandatory consumer protections. Questions: open an issue at github.com/michaelavoyan/JobJade."),
  ];

  return (
    <div className="onboarding-backdrop" onClick={onClose}>
      <div className="onboarding privacy" tabIndex={-1} ref={panel} role="dialog" aria-modal="true" aria-labelledby="terms-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="terms-title">{t("Terms of use")}</h2>
        <div className="onboarding-body">
          {paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        </div>
        <div className="onboarding-actions">
          <span className="onboarding-progress" />
          <button type="button" className="primary" onClick={onClose}>{t("Close")}</button>
        </div>
      </div>
    </div>
  );
}

export function TermsGate() {
  const show = useTermsStore((store) => store.show);
  const close = useTermsStore((store) => store.close);
  if (!show) return null;
  return <TermsDialog onClose={close} />;
}
