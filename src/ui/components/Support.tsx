import { useDialogFocus } from "../hooks/useDialogFocus.ts";
import { useEffect } from "react";
import { useSupportStore } from "../state/support.ts";
import { useI18n } from "../i18n/index.ts";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function providerName(url: string): string {
  try {
    const parsed = new URL(url);
    if (/(^|\.)github\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith("/sponsors/")) {
      return "GitHub Sponsors";
    }
    if (/(^|\.)ko-fi\.com$/i.test(parsed.hostname)) return "Ko-fi";
    if (/(^|\.)paypal\.me$/i.test(parsed.hostname)) return "PayPal";
  } catch {
    /* fall through */
  }
  return "";
}

function providerLabel(url: string, t: Translate): string {
  return providerName(url) || t("the support page");
}

function tipLabel(url: string, t: Translate): string {
  const name = providerName(url);
  return name === "Ko-fi" || name === "PayPal"
    ? t("Send a one-time tip via {provider}", { provider: name })
    : t("Send a one-time tip");
}

function githubLabel(url: string, t: Translate): string {
  return providerName(url) === "GitHub Sponsors"
    ? t("Sponsor on GitHub Sponsors")
    : t("Support JobJade");
}

function SupportDialog({
  supportUrl,
  tipUrl,
  onClose,
}: {
  supportUrl?: string;
  tipUrl?: string;
  onClose: () => void;
}) {
  const panel = useDialogFocus<HTMLDivElement>();
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const providerNote =
    tipUrl && supportUrl
      ? t("No GitHub account is needed for the one-time tip. Both pages open in new tabs and handle the payment.")
      : tipUrl
        ? t("{provider} opens in a new tab and handles the payment.", { provider: providerLabel(tipUrl, t) })
        : supportUrl
          ? providerName(supportUrl) === "GitHub Sponsors"
            ? t("GitHub Sponsors opens in a new tab and handles the payment.")
            : t("The support page opens in a new tab and is run by a payment provider.")
          : "";

  return (
    <div className="onboarding-backdrop" onClick={onClose}>
      <div
        className="onboarding support"
        tabIndex={-1}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="support-title"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="support-kicker">{t("Voluntary support")}</p>
        <h2 id="support-title">{t("Support JobJade")}</h2>
        <div className="onboarding-body">
          <p className="support-lede">
            {t("JobJade is free to use. Running it costs real money: the model reads CVs and scores postings, and the company search queries cost money too.")}
          </p>
          <ul className="support-uses">
            <li>
              <span className="support-use-name">{t("Model tokens")}</span>
              <span className="support-use-text">{t("Reading CVs and scoring postings")}</span>
            </li>
            <li>
              <span className="support-use-name">{t("Search queries")}</span>
              <span className="support-use-text">{t("Finding companies and open roles")}</span>
            </li>
            <li>
              <span className="support-use-name">{t("Hosting")}</span>
              <span className="support-use-text">{t("Keeping the hosted demo online")}</span>
            </li>
          </ul>
          <p className="note">
            {t("Support is voluntary. It buys no credits, priority or extra feature, is not a charitable donation, and gives no tax receipt. Access does not depend on it.")}
          </p>
          {providerNote ? <p className="note">{providerNote}</p> : null}
        </div>
        <div className="support-choices">
          {tipUrl && (
            <a
              className="support-choice"
              href={tipUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              {tipLabel(tipUrl, t)} <span aria-hidden="true">↗</span>
            </a>
          )}
          {supportUrl && (
            <a
              className="support-choice"
              href={supportUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              {githubLabel(supportUrl, t)} <span aria-hidden="true">↗</span>
            </a>
          )}
        </div>
        <div className="onboarding-actions support-dialog-actions">
          <button type="button" className="ghost support-not-now" onClick={onClose}>
            {t("Not now")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Footer, header and Settings share the dialog; rendering it twice would stack modals. */
export function SupportGate({
  supportUrl,
  tipUrl,
}: {
  supportUrl?: string;
  tipUrl?: string;
}) {
  const show = useSupportStore((store) => store.show);
  const close = useSupportStore((store) => store.close);
  if (!show || (!supportUrl && !tipUrl)) return null;
  return <SupportDialog supportUrl={supportUrl} tipUrl={tipUrl} onClose={close} />;
}

/**
 * A dismissible card after a real outcome, not a modal on arrival. It is hidden
 * entirely when the deployment has no support page.
 */
export function SupportPrompt({
  supportUrl,
  tipUrl,
}: {
  supportUrl?: string;
  tipUrl?: string;
}) {
  const prompt = useSupportStore((store) => store.prompt);
  const open = useSupportStore((store) => store.open);
  const dismiss = useSupportStore((store) => store.dismissPrompt);
  const { t } = useI18n();
  if (!prompt || (!supportUrl && !tipUrl)) return null;

  return (
    <aside className="support-card" role="status">
      <p className="support-card-title">{t("Glad it helped.")}</p>
      <p className="support-card-text">
        {t("JobJade is free. If it saved you time, you can chip in for model tokens, search queries and hosting.")}
      </p>
      <div className="support-actions">
        <button type="button" className="ghost" onClick={dismiss}>
          {t("Dismiss")}
        </button>
        <button type="button" className="ghost" onClick={open}>
          {t("Sponsor")}
        </button>
      </div>
    </aside>
  );
}
