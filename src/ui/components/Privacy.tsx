import { useDialogFocus } from "../hooks/useDialogFocus.ts";
import { useEffect } from "react";
import { usePrivacyStore } from "../state/privacy.ts";
import { useI18n } from "../i18n/index.ts";
import {
  PRIVACY_OWNER_INDEX,
  PRIVACY_OWNER_PARAGRAPH,
  PRIVACY_PARAGRAPHS,
} from "../../shared/legal.ts";

function PrivacyDialog({ ownerMode, onClose }: { ownerMode?: boolean; onClose: () => void }) {
  const panel = useDialogFocus<HTMLDivElement>();
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const paragraphs = PRIVACY_PARAGRAPHS.map((paragraph) => t(paragraph));
  if (ownerMode) {
    paragraphs.splice(PRIVACY_OWNER_INDEX, 0, t(PRIVACY_OWNER_PARAGRAPH));
  }

  return (
    <div className="onboarding-backdrop" onClick={onClose}>
      <div className="onboarding privacy" tabIndex={-1} ref={panel} role="dialog" aria-modal="true" aria-labelledby="privacy-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="privacy-title">{t("Privacy notice")}</h2>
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

export function PrivacyGate({ ownerMode }: { ownerMode?: boolean }) {
  const show = usePrivacyStore((store) => store.show);
  const close = usePrivacyStore((store) => store.close);
  if (!show) return null;
  return <PrivacyDialog ownerMode={ownerMode} onClose={close} />;
}
