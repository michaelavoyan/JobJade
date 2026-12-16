import { useDialogFocus } from "../hooks/useDialogFocus.ts";
import { useEffect } from "react";
import { usePrivacyStore } from "../state/privacy.ts";
import { useI18n } from "../i18n/index.ts";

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

  const paragraphs = [
    t("Effective 16 December 2026. By using JobJade you acknowledge this privacy notice. If you do not accept it, do not use the site."),
    t("Who is responsible. Michael Avoyan, contactable through github.com/michaelavoyan/JobJade. This site has no account and no server-side JobJade database."),
    t("Your CV, jobs, decisions and any key you enter stay in this browser. They are kept until you clear site data or use Clear data in Settings."),
    t("What leaves the browser. Three kinds of request, and only when the feature needs them: when you add a CV or score postings, the CV text, your profile and posting text go to the model provider; when you search for companies with a search key, the query goes to the search provider; when you search for jobs or refresh companies, JobJade requests public job boards and company directories. The model and search providers are the ones you configure in Settings, or the ones this deployment supplies in owner mode. Their own privacy terms and retention policies apply, and processing may happen outside your country. Job-board and directory sites, or the Cloudflare relay for boards that block browser requests, receive the request and your IP address, but not your CV, profile or keys."),
  ];
  if (ownerMode) {
    paragraphs.push(
      t("This site supplies the keys through a proxy, so requests are billed to its owner. The proxy forwards model and search requests and stores neither your CV nor your results; a per-address daily counter enforces the owner-funded usage limit."),
    );
  }
  paragraphs.push(
    t("Hosting. Cloudflare delivers the site and the proxy. It processes request metadata such as your IP address for delivery, security and abuse prevention, and may set a security cookie during a bot challenge, under Cloudflare’s terms."),
    t("No tracking. There are no advertising cookies, no analytics and no sale of personal data. Local storage keeps the theme, guide and support-prompt flags in your browser; they are never sent to us."),
    t("Support. A support link opens a payment provider in a new tab. That provider processes the payment and any donor details under its own policy; JobJade receives no donor identity."),
    t("Your rights. Depending on where you live, you may have rights to access, correct, delete or object to processing. Most data never reaches us; clear it in the browser. For the proxy logs or provider requests, contact us through the repository. You may also complain to your local data-protection authority."),
    t("Clearing site data deletes everything here. Export your data first if you want a backup."),
  );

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
