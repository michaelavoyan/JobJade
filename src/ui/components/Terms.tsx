import { useDialogFocus } from "../hooks/useDialogFocus.ts";
import { useEffect } from "react";
import { useTermsStore } from "../state/terms.ts";
import { useI18n } from "../i18n/index.ts";
import { TERMS_PARAGRAPHS } from "../../shared/legal.ts";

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

  const paragraphs = TERMS_PARAGRAPHS.map((paragraph) => t(paragraph));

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
