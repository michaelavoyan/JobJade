import { usePrivacyStore } from "../state/privacy.ts";
import { useTermsStore } from "../state/terms.ts";
import { useSupportStore } from "../state/support.ts";
import { useGuideStore } from "../state/guide.ts";
import { useI18n } from "../i18n/index.ts";
import { SupportHeart } from "./SupportHeart.tsx";

function GitHubIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function MediumIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M13.54 12a6.8 6.8 0 0 1-6.77 6.82A6.8 6.8 0 0 1 0 12a6.8 6.8 0 0 1 6.77-6.82A6.8 6.8 0 0 1 13.54 12Zm7.42 0c0 3.54-1.51 6.42-3.38 6.42-1.87 0-3.39-2.88-3.39-6.42s1.52-6.42 3.39-6.42 3.38 2.88 3.38 6.42ZM24 12c0 3.17-.53 5.75-1.19 5.75-.66 0-1.19-2.58-1.19-5.75s.53-5.75 1.19-5.75S24 8.83 24 12Z" />
    </svg>
  );
}

function LinkedInIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M20.45 20.45h-3.55v-5.57c0-1.33-.03-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.45v6.29ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13Zm1.78 13.02H3.55V9h3.57v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z" />
    </svg>
  );
}

function FacebookIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.099 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.413c0-3.026 1.792-4.697 4.533-4.697 1.313 0 2.686.235 2.686.235v2.971h-1.513c-1.491 0-1.956.93-1.956 1.886v2.265h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.099 24 12.073Z" />
    </svg>
  );
}

export function Footer({ version, supportUrl }: { version?: string; supportUrl?: string }) {
  const openPrivacy = usePrivacyStore((store) => store.open);
  const openTerms = useTermsStore((store) => store.open);
  const openSupport = useSupportStore((store) => store.open);
  const openGuide = useGuideStore((store) => store.open);
  const { t } = useI18n();
  return (
    <footer className="site-footer">
      <div className="who">
        <span dir="ltr">
          © {new Date().getFullYear()} Michael Avoyan
          {version ? ` · v${version}` : ""}
        </span>
        <a
          href="https://github.com/michaelavoyan/JobJade"
          target="_blank"
          rel="noreferrer noopener"
          aria-label="GitHub"
          title="GitHub"
        >
          <GitHubIcon />
        </a>
        <a
          href="https://www.linkedin.com/company/jobjade/"
          target="_blank"
          rel="noreferrer noopener"
          aria-label="LinkedIn"
          title="LinkedIn"
        >
          <LinkedInIcon />
        </a>
        <a
          href="https://www.facebook.com/profile.php?id=61597444394294"
          target="_blank"
          rel="noreferrer noopener"
          aria-label="Facebook"
          title="Facebook"
        >
          <FacebookIcon />
        </a>
        <a
          href="https://medium.com/@michael.avoyan"
          target="_blank"
          rel="noreferrer noopener"
          aria-label="Medium"
          title="Medium"
        >
          <MediumIcon />
        </a>
      </div>
      <div className="links">
        <button type="button" className="footer-button" onClick={openGuide}>
          {t("How it works")}
        </button>
        <span className="sep" aria-hidden="true">·</span>
        <button type="button" className="footer-button" onClick={openPrivacy}>
          {t("Privacy")}
        </button>
        <span className="sep" aria-hidden="true">·</span>
        <button type="button" className="footer-button" onClick={openTerms}>
          {t("Terms")}
        </button>
        <span className="sep" aria-hidden="true">·</span>
        <a
          className="footer-button"
          href="https://github.com/michaelavoyan/JobJade/blob/main/LICENSE"
          target="_blank"
          rel="noreferrer noopener"
        >
          {t("License")}
        </a>
        {supportUrl ? (
          <>
            <span className="sep" aria-hidden="true">·</span>
            <button type="button" className="footer-button support-button" onClick={openSupport}>
              <SupportHeart id="support-heart-gradient-footer" />
              {t("Support")}
            </button>
          </>
        ) : null}
      </div>
    </footer>
  );
}
