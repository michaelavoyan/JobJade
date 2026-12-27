/** Shared browser security headers mirrored by the Worker, local server and preview. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://api.anthropic.com https://api.openai.com https://api.deepseek.com https://opencode.ai https://cloudflareinsights.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io https://boards-api.greenhouse.io https://api.lever.co https://jobs.lever.co https://api.ashbyhq.com https://jobs.ashbyhq.com https://www.comeet.co https://www.comeet.com https://remoteok.com https://jobs.workable.com https://apply.workable.com https://api.smartrecruiters.com https://jobs.smartrecruiters.com https://api.adzuna.com https://jooble.org https://*.supabase.co https://*.comeet.com https://www.israelhightech.com https://api.usaspending.gov https://www.usaspending.gov https://data.gov.il https://data.ny.gov https://data.texas.gov https://en.wikipedia.org",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
};

export const APP_ISOLATION_HEADERS: Record<string, string> = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export const API_HEADERS: Record<string, string> = {
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
};
