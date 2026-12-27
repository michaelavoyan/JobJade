/**
 * Product legal copy. The in-app Privacy and Terms dialogs translate these
 * strings; static legal pages are retired.
 */
export const PRIVACY_PARAGRAPHS = [
  "Effective 16 December 2026. By using JobJade you acknowledge this privacy notice. If you do not accept it, do not use the site.",
  "Who is responsible. Michael Avoyan, contactable through github.com/michaelavoyan/JobJade. This site has no account and no server-side JobJade database.",
  "Your CV, jobs, decisions and any key you enter stay in this browser. They are kept until you clear site data or use Clear data in Settings.",
  "What leaves the browser. Two kinds of feature request, and only when the feature needs them: when you add a CV or score postings, the CV text, your profile and posting text go to the model provider; when you search for jobs or refresh companies, JobJade requests public job boards and company directories. The model provider is the one you configure in Settings, or the one this deployment supplies in owner mode. Its own privacy terms and retention policies apply, and processing may happen outside your country. Job-board and directory sites, or the Cloudflare relay for boards that block browser requests, receive the request and your IP address, but not your CV, profile or keys.",
  "Hosting. Cloudflare delivers the site and the proxy. It processes request metadata such as your IP address for delivery, security and abuse prevention, and your coarse country may choose the default market on first open; that country is not stored or sent to analytics. It may set a security cookie during a bot challenge, under Cloudflare’s terms.",
  "No ad tracking. There are no advertising cookies, no third-party tracking pixels and no sale of personal data. When enabled by the site operator, Cloudflare Web Analytics and a first-party endpoint count page views and anonymous aggregate events (such as app opened, CV upload succeeded or search completed) without cookies, user IDs or CV, job or profile content. Local storage keeps the theme, language choice and support-prompt timestamps in your browser; session storage keeps the scroll position. Theme, support-prompt timestamps and scroll position are never sent to us; when analytics is enabled, the language code is included in anonymous aggregate events. When a Sentry error-reporting DSN is configured, application errors send the error message and stack trace, release, route and selected market to Sentry in the EU or US region accordingly; CV, job, profile content and API keys are not sent.",
  "Support. A support link opens a payment provider in a new tab. That provider processes the payment and any donor details under its own policy; JobJade receives no donor identity.",
  "Your rights. Depending on where you live, you may have rights to access, correct, delete or object to processing. Most data never reaches us; clear it in the browser. For the proxy logs or provider requests, contact us through the repository. You may also complain to your local data-protection authority.",
  "Clearing site data deletes everything here. Export your data first if you want a backup.",
];

export const PRIVACY_OWNER_PARAGRAPH =
  "This site supplies the keys through a proxy, so requests are billed to its owner. The proxy forwards model requests and stores neither your CV nor your results; a per-address daily counter enforces the owner-funded usage limit.";

/** The owner-mode paragraph sits after the "what leaves" paragraph. */
export const PRIVACY_OWNER_INDEX = 3;

export const TERMS_PARAGRAPHS = [
  "Effective 16 December 2026. By using JobJade you accept these terms. If you do not accept them, do not use the site.",
  "What this is. JobJade reads your CV, searches public job sources and scores postings with an AI model. A deterministic filter drops some postings before scoring — wrong location, plan exclusions, duplicates, clearance or citizenship requirements and below-floor pay — and records the reason. Scores and reasons are suggestions, not facts. The model can be wrong, incomplete or biased, and a filtered posting is not judged at all. You decide what to apply to; verify every posting and its requirements yourself.",
  "No employment guarantee. The site does not promise interviews, offers or employment, and is not a recruiter, employment agency or legal adviser.",
  "Eligibility. You must be at least 18 and able to enter a binding agreement.",
  "Acceptable use. Do not use the site unlawfully, to scrape or overload third-party services, to bypass rate limits, or to offer it — or a modified version — as a competing hosted or managed service. In owner mode the site pays for model calls: fair use applies, and access may be rate-limited or blocked to prevent abuse.",
  "Your data. Your CV, jobs and decisions stay in your browser; Clear data removes them and resets the view. You are responsible for exporting anything you want to keep. Text you choose to process is sent to the model provider, and public job boards and company directories are requested, as described in the privacy notice.",
  "Support. The site may offer a voluntary support link. It is not a purchase, gives no credits, priority, extra feature or tax receipt, and does not affect access. The payment provider handles the payment under its own terms.",
  "Third-party material. Job postings, career pages and models belong to their owners and are governed by their terms. Links are provided as-is; JobJade does not control and is not responsible for them.",
  "Intellectual property. The JobJade source is licensed under FSL-1.1-MIT; see the LICENSE file. Your CV and notes remain yours. Job postings remain their owners'.",
  "Disclaimer and liability. The site is provided “as is”, without warranties to the extent permitted by law. To the extent permitted by law, Michael Avoyan is not liable for indirect, incidental or consequential loss, or for decisions you make from a score, a posting or a missing posting. Nothing here limits rights that consumer law does not allow to be limited.",
  "Changes and law. These terms may change; the effective date above changes with them. They are governed by the laws of Israel, and the courts of Israel have jurisdiction, without affecting mandatory consumer protections. Questions: open an issue at github.com/michaelavoyan/JobJade.",
];
