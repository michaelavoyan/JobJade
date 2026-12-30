/**
 * Minimal Sentry envelope client shared by the browser, the local web worker
 * and the Cloudflare Worker. It uses Sentry's public DSN and HTTP envelope
 * endpoint directly, so the app stays dependency-free and the DSN can be
 * omitted without changing behaviour.
 *
 * Privacy: only sanitized error text, stack frames, release, environment and
 * coarse context labels are sent. CVs, jobs, profiles, API keys, bearer tokens
 * and emails are redacted or never collected.
 */

export type SentryMarket = "il" | "us";

export interface SentryContext {
  source: "browser" | "web-worker" | "cloudflare-worker" | "node";
  operation?: string;
  phase?: string;
  locale?: string;
  mode?: string;
  route?: string;
  market?: string;
}

export interface SentryInit {
  /** Default DSN, used for Israel and any unknown market (EU region). */
  dsn?: string;
  /** Optional US-market DSN; falls back to `dsn` when unset. */
  usDsn?: string;
  /** Default market when a call does not pass one in the context. */
  market?: string;
  /** Dynamic market lookup for global error handlers (browser / web worker). */
  getMarket?: () => string | undefined;
  release?: string;
  environment?: string;
  fetchFn?: typeof fetch;
}

interface ParsedDsn {
  origin: string;
  projectId: string;
  publicKey: string;
}

interface ErrorDetails {
  type: string;
  message: string;
  stack?: string;
  frames: { filename: string; lineno: number; colno: number; function?: string }[];
}

const MAX_MESSAGE = 500;
const MAX_STACK_FRAMES = 25;

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted-jwt]"],
  [/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xoxb|xoxp|AIza)[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]"],
];

/** Normalize a market to the two codes Sentry routing knows; others are ignored. */
export function normalizeSentryMarket(value: unknown): SentryMarket | undefined {
  const code = String(value ?? "").trim().toLowerCase();
  return code === "il" || code === "us" ? code : undefined;
}

/** Pick the regional DSN for a market; US falls back to the default if unset. */
export function resolveSentryDsn(init: SentryInit | undefined, market?: string): string | undefined {
  if (!init) return undefined;
  const code = normalizeSentryMarket(market ?? init.market);
  const candidate = code === "us" ? init.usDsn?.trim() || init.dsn?.trim() : init.dsn?.trim();
  return candidate || undefined;
}

/** True when either configured DSN is a valid Sentry endpoint. */
export function sentryConfigured(init: SentryInit | undefined): boolean {
  if (!init) return false;
  return Boolean(parseSentryDsn(init.dsn ?? "") || parseSentryDsn(init.usDsn ?? ""));
}

/** Parse a standard Sentry DSN; malformed or empty DSNs disable reporting. */
export function parseSentryDsn(dsn: string): ParsedDsn | null {
  const value = dsn.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!publicKey || !projectId || !url.hostname) return null;
    if (!/^\d+$/.test(projectId)) return null;
    return { origin: url.origin, projectId, publicKey };
  } catch {
    return null;
  }
}

/** Remove credentials and URLs query strings from text before it leaves the app. */
export function redactSentryText(value: string): string {
  let text = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  // Drop query strings and fragments from URLs in messages and stack frames.
  text = text.replace(/(https?:\/\/[^\s)]+)/gi, (url) => {
    try {
      const parsed = new URL(url);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return url;
    }
  });
  return text.slice(0, 4000);
}

function parseFrames(stack: string): ErrorDetails["frames"] {
  const frames: ErrorDetails["frames"] = [];
  for (const raw of stack.split("\n").slice(1)) {
    const line = raw.trim();
    if (!line.startsWith("at ")) continue;
    const location = /(?:\(|^at\s+)([^()\s]+):(\d+):(\d+)\)?$/.exec(line);
    if (!location) continue;
    const before = /^at\s+(?:(.*?)\s+)?\(?/.exec(line)?.[1];
    frames.push({
      filename: redactSentryText(location[1]),
      lineno: Number(location[2]),
      colno: Number(location[3]),
      ...(before ? { function: redactSentryText(before).slice(0, 120) } : {}),
    });
  }
  return frames.slice(-MAX_STACK_FRAMES).reverse();
}

/** Browser/WebView-injected scripts (in-app browsers, extensions) are not our bugs. */
const IGNORED_STACK_SOURCE =
  /^(?:iabjs|chrome-extension|moz-extension|safari-extension|safari-web-extension|webkit-masked-url):/i;

/**
 * Outlook SafeLinks / CefSharp scanners inject a bridge whose lost COM object
 * rejects promises with this non-Error text. Our global rejection handler wraps
 * it into an Error whose stack points at our bundle, so filter by message.
 */
const IGNORED_INJECTED_BRIDGE_REJECTION =
  /^(?:(?:UnhandledRejection|Non-Error promise rejection captured with value):\s*)?Object Not Found Matching Id:\d+(?:, MethodName:[A-Za-z0-9_$]+, ParamCount:\d+)?$/;

function ignoredSource(filename: unknown): boolean {
  return typeof filename === "string" && IGNORED_STACK_SOURCE.test(filename.trim());
}

/** True when every frame in a stack belongs to an injected external script. */
function externalOnlyStack(stack: string): boolean {
  const sources: string[] = [];
  for (const line of stack.split("\n").slice(1)) {
    const match = /(?:^|\bat\s+|@|\()([^\s()@]+):\d+:\d+\)?$/.exec(line.trim());
    if (match) sources.push(match[1]);
  }
  return sources.length > 0 && sources.every((source) => IGNORED_STACK_SOURCE.test(source));
}

function describeError(error: unknown): ErrorDetails {
  const record = error as { name?: unknown; message?: unknown; stack?: unknown };
  const isError = error instanceof Error || (record && typeof record.message === "string" && typeof record.stack === "string");
  const type = (record?.name as string) || "Error";
  const rawMessage = record?.message !== undefined ? String(record.message) : String(error);
  const message = redactSentryText(rawMessage).slice(0, MAX_MESSAGE);
  // Keep raw line/column suffixes while parsing; each frame's filename and
  // function are redacted individually below.
  const stack = typeof record?.stack === "string" ? record.stack : undefined;
  return {
    type: String(type).slice(0, 80),
    message: isError || rawMessage ? message : "Unknown error",
    ...(stack ? { stack } : {}),
    frames: stack ? parseFrames(stack) : [],
  };
}

export function shouldReportSentryError(error: unknown): boolean {
  const record = error as { name?: unknown; message?: unknown; stack?: unknown };
  const name = String(record?.name ?? "");
  const message = String(record?.message ?? error ?? "");
  if (name === "AbortError" || name === "TimeoutError") return false;
  if (IGNORED_INJECTED_BRIDGE_REJECTION.test(message.trim())) return false;
  if (/^(cancelled|stopped|stopped by the user)$/i.test(message.trim())) return false;
  if (
    /^(?:OPFS storage is not available|The operation failed for an unknown transient reason)/i.test(
      message.trim(),
    )
  ) {
    return false;
  }
  if (typeof record?.stack === "string" && externalOnlyStack(record.stack)) return false;
  return true;
}

function cleanContext(context: SentryContext): Record<string, string> {
  const out: Record<string, string> = { source: context.source };
  for (const key of ["operation", "phase", "locale", "mode"] as const) {
    const value = context[key];
    if (typeof value === "string" && value.trim()) {
      out[key] = redactSentryText(value).slice(0, 120);
    }
  }
  if (context.route) {
    const route = redactSentryText(context.route).split(/[?#]/)[0];
    if (route) out.route = route.slice(0, 200);
  }
  const market = normalizeSentryMarket(context.market);
  if (market) out.market = market;
  return out;
}

export function buildSentryEnvelope(
  error: unknown,
  context: SentryContext,
  init: SentryInit,
): { url: string; headers: Record<string, string>; body: string } | null {
  const market = normalizeSentryMarket(context.market ?? init.market);
  const dsnValue = resolveSentryDsn(init, market);
  if (!dsnValue) return null;
  const dsn = parseSentryDsn(dsnValue);
  if (!dsn) return null;
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const details = describeError(error);
  const release = init.release ?? "dev";
  const environment = init.environment ?? "production";
  const contextFields = cleanContext({ ...context, ...(market ? { market } : {}) });
  const event = {
    event_id: eventId,
    timestamp: Math.floor(Date.now() / 1000),
    platform: "javascript",
    level: "error",
    release,
    environment,
    logger: "jobjade",
    ...(context.operation ? { transaction: redactSentryText(context.operation).slice(0, 120) } : {}),
    exception: {
      values: [
        {
          type: details.type,
          value: details.message,
          ...(details.frames.length ? { stacktrace: { frames: details.frames } } : {}),
        },
      ],
    },
    tags: {
      source: contextFields.source,
      ...(contextFields.operation ? { operation: contextFields.operation } : {}),
      ...(market ? { market } : {}),
    },
    extra: contextFields,
  };
  const envelope = [
    JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: dsnValue }),
    JSON.stringify({ type: "event", content_type: "application/json" }),
    JSON.stringify(event),
  ].join("\n");
  const query = new URLSearchParams({
    sentry_key: dsn.publicKey,
    sentry_version: "7",
    sentry_client: `jobjade/${release}`,
  });
  return {
    url: `${dsn.origin}/api/${dsn.projectId}/envelope/?${query.toString()}`,
    headers: { "content-type": "application/x-sentry-envelope" },
    body: envelope,
  };
}

/** Send one error event without ever throwing into the product flow. */
export async function sendSentryError(
  init: SentryInit | undefined,
  error: unknown,
  context: SentryContext,
): Promise<boolean> {
  if (!init || !shouldReportSentryError(error)) return false;
  if (!resolveSentryDsn(init, context.market)) return false;
  const envelope = buildSentryEnvelope(error, context, init);
  if (!envelope) return false;
  const fetchFn = init.fetchFn ?? globalThis.fetch;
  if (!fetchFn) return false;
  try {
    const init: RequestInit = {
      method: "POST",
      headers: envelope.headers,
      body: envelope.body,
      ...(typeof (globalThis as { window?: unknown }).window !== "undefined" ? { keepalive: true } : {}),
    };
    const response = await fetchFn(envelope.url, init);
    return response.ok;
  } catch {
    return false;
  }
}

export function captureSentryError(
  init: SentryInit | undefined,
  error: unknown,
  context: SentryContext,
): Promise<boolean> {
  return sendSentryError(init, error, context);
}

/** Attach uncaught-error listeners for a window or worker global scope. */
export function installSentryErrorHandlers(
  init: SentryInit & { source: SentryContext["source"] },
): void {
  if (!sentryConfigured(init)) return;
  const scope = globalThis as unknown as {
    addEventListener?: (type: string, listener: (event: unknown) => void) => void;
    __jobjadeSentryInstalled?: string[];
    location?: { pathname?: string };
  };
  if (typeof scope.addEventListener !== "function") return;
  scope.__jobjadeSentryInstalled ??= [];
  if (scope.__jobjadeSentryInstalled.includes(init.source)) return;
  scope.__jobjadeSentryInstalled.push(init.source);

  const route = () => scope.location?.pathname;
  const market = () => init.getMarket?.() ?? init.market;
  scope.addEventListener("error", (event) => {
    const errorEvent = event as { error?: unknown; message?: string; filename?: string };
    if (ignoredSource(errorEvent.filename)) return;
    const error = errorEvent.error ?? new Error(errorEvent.message || "Unhandled error");
    const active = market();
    void sendSentryError(init, error, {
      source: init.source,
      operation: "unhandled-error",
      ...(active ? { market: active } : {}),
      ...(route() ? { route: route() } : {}),
    });
  });
  scope.addEventListener("unhandledrejection", (event) => {
    const reason = (event as { reason?: unknown }).reason;
    const active = market();
    void sendSentryError(init, reason instanceof Error ? reason : new Error(String(reason)), {
      source: init.source,
      operation: "unhandled-rejection",
      ...(active ? { market: active } : {}),
      ...(route() ? { route: route() } : {}),
    });
  });
}
