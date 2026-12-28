import { Dialog } from "./Dialog.tsx";
import { useTermsStore } from "../state/terms.ts";
import { useI18n } from "../i18n/index.ts";
import { TERMS_PARAGRAPHS } from "../../shared/legal.ts";

function TermsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();

  const paragraphs = TERMS_PARAGRAPHS.map((paragraph) => t(paragraph));

  return (
    <Dialog onClose={onClose} className="onboarding privacy" labelledBy="terms-title">
        <h2 id="terms-title">{t("Terms of use")}</h2>
        <div className="onboarding-body">
          {paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        </div>
        <div className="onboarding-actions">
          <span className="onboarding-progress" />
          <button type="button" className="primary" onClick={onClose}>{t("Close")}</button>
        </div>
    </Dialog>
  );
}

export function TermsGate() {
  const show = useTermsStore((store) => store.show);
  const close = useTermsStore((store) => store.close);
  if (!show) return null;
  return <TermsDialog onClose={close} />;
}
