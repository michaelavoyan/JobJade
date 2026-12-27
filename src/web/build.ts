declare const __SETTINGS_ON__: boolean;
declare const __APP_VERSION__: string;
declare const __LLM_MODEL__: string;
declare const __SUPPORT_URL__: string;
declare const __TIP_URL__: string;
declare const __INDEX_PUBLIC_KEY__: string;
declare const __SENTRY_DSN__: string;
declare const __SENTRY_DSN_US__: string;

/** Build-time switch: true keeps per-user keys, false uses the Worker proxy. */
export const SETTINGS_ON = typeof __SETTINGS_ON__ === "boolean" ? __SETTINGS_ON__ : true;

/** The package version, shown in the footer. */
export const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

/** Owner-mode model identity baked at deploy so score invalidation sees model changes. */
export const OWNER_LLM_MODEL = typeof __LLM_MODEL__ === "string" ? __LLM_MODEL__ : "";

/** Empty when the deployment has no support page; the UI then hides every link. */
export const SUPPORT_URL = typeof __SUPPORT_URL__ === "string" ? __SUPPORT_URL__ : "";

/** Optional one-time tip page (Ko-fi, PayPal.me) for visitors without GitHub. */
export const TIP_URL = typeof __TIP_URL__ === "string" ? __TIP_URL__ : "";

/** Empty when this build has no shared company index; verification fails closed. */
export const INDEX_PUBLIC_KEY =
  typeof __INDEX_PUBLIC_KEY__ === "string" ? __INDEX_PUBLIC_KEY__ : "";

/** Optional public Sentry DSN for Israel/default traffic (EU region). */
export const SENTRY_DSN =
  typeof __SENTRY_DSN__ === "string" ? __SENTRY_DSN__ : "";

/** Optional public Sentry DSN for US-market traffic. Empty falls back to SENTRY_DSN. */
export const SENTRY_DSN_US =
  typeof __SENTRY_DSN_US__ === "string" ? __SENTRY_DSN_US__ : "";
