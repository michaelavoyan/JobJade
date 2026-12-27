import {
  isApiPath,
  isAppPath,
  isDraftRoute,
  isStaticRoute,
  staticPathRedirect,
} from "../shared/seo-routes.ts";
import { parseAnalyticsPayload } from "../shared/analytics.ts";
import { captureSentryError, normalizeSentryMarket } from "../shared/sentry.ts";
import { API_HEADERS, APP_ISOLATION_HEADERS, SECURITY_HEADERS } from "../shared/security-headers.ts";
import { isLlmProvider, LLM_PROVIDERS } from "../shared/providers.ts";
import { isIndexMarket, LEGACY_ROOT_INDEX_MARKET } from "../shared/market-manifest.ts";

/**
 * The only server in the local-first design: a key proxy for owner mode.
 *
 * With IS_SETTINGS_ON=false the page drops the key fields and sends model/search
 * requests here. The owner keys live in Worker secrets, never in dist/web.
 * The endpoint is public; put Cloudflare Access or a rate limit in front of it
 * if the site is not private.
 */
interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

interface LimitStub {
  fetch(request: string): Promise<Response>;
}

interface LimitNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): LimitStub;
}

export interface Env {
  ASSETS: Fetcher;
  OWNER_LLM_PROVIDER?: string;
  OWNER_LLM_MODEL?: string;
  OWNER_LLM_KEY?: string;
  /** "true" exposes the funnel, reject reasons and the plan's internals. */
  DEBUG_UI?: string;
  /** Comma-separated addresses allowed to see them. Without it, nobody does. */
  DEBUG_IPS?: string;
  /** The signed company index, built by CI. Absent when the bucket is not bound. */
  COMPANIES?: {
    get(key: string): Promise<{ text(): Promise<string> } | null>;
  };
  /** Durable Object namespace for the per-address daily limit. */
  RUN_LIMIT?: LimitNamespace;
  /** Owner-funded requests per address per day; 0 disables the limit. */
  OWNER_LLM_DAILY?: string;
  /** Owner-funded model tokens per address per day; defaults to 2,000,000. */
  OWNER_LLM_DAILY_TOKENS?: string;
  OWNER_ADZUNA_DAILY?: string;
  OWNER_JOOBLE_DAILY?: string;
  /** Comma-separated Adzuna country codes allowed through the feed proxy. */
  OWNER_ADZUNA_COUNTRIES?: string;
  /** Adzuna country job feed credentials; server-side only. */
  ADZUNA_APP_ID?: string;
  ADZUNA_APP_KEY?: string;
  /** Jooble partner API key; server-side only. */
  JOOBLE_KEY?: string;
  /** Anonymous aggregate funnel events (Workers Analytics Engine, free tier). */
  ANALYTICS?: AnalyticsDataset;
  /** Optional public Sentry DSN for default/EU (Israel) Worker errors. */
  SENTRY_DSN?: string;
  /** Optional public Sentry DSN for US-market Worker errors. */
  SENTRY_DSN_US?: string;
  /** Release version injected by the deploy workflow for /api/health. */
  APP_VERSION?: string;
}

export interface AnalyticsDataset {
  writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

const LOG_FIELDS = new Set([
  "route",
  "operation",
  "provider",
  "status",
  "upstreamStatus",
  "durationMs",
  "market",
  "reason",
  "kind",
]);

/**
 * One sanitized JSON line for Cloudflare Workers Logs. Only fixed, coarse
 * fields are allowed; request bodies, headers, IPs, prompts, queries and keys
 * can never reach the log stream through this helper.
 */
export function logEvent(event: string, fields: Record<string, unknown> = {}): void {
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!LOG_FIELDS.has(key)) continue;
    if (typeof value === "string") clean[key] = value.replace(/[\r\n]+/g, " ").slice(0, 120);
    else if (typeof value === "number" && Number.isFinite(value)) clean[key] = Math.round(value);
    else if (typeof value === "boolean") clean[key] = value;
  }
  console.log(JSON.stringify({ event, ts: new Date().toISOString(), ...clean }));
}

/** An address as a number, or null when it is not one. */
function ipBits(value: string): { family: 4 | 6; bits: bigint } | null {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    return { family: 4, bits: octets.reduce((n, octet) => (n << 8n) | BigInt(octet), 0n) };
  }

  const halves = value.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 && missing < 0) return null;
  const groups = halves.length === 2 ? [...left, ...Array(missing).fill("0"), ...right] : left;
  if (groups.length !== 8) return null;

  let bits = 0n;
  for (const group of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
    bits = (bits << 16n) | BigInt(parseInt(group, 16));
  }
  return { family: 6, bits };
}

/**
 * An entry is an address or a prefix. IPv6 privacy addresses rotate within the
 * household prefix, so the owner lists the /64 rather than today's host.
 */
export function ipAllowed(ip: string, entry: string): boolean {
  const parts = entry.split("/");
  if (parts.length > 2) return false;
  const [base, prefix] = parts;
  const caller = ipBits(ip);
  const range = ipBits(base);
  if (!caller || !range || caller.family !== range.family) return false;

  const width = caller.family === 4 ? 32 : 128;
  if (prefix !== undefined && !/^\d+$/.test(prefix)) return false;
  const size = prefix === undefined ? width : Number(prefix);
  if (!Number.isInteger(size) || size < 0 || size > width) return false;

  const shift = BigInt(width - size);
  return caller.bits >> shift === range.bits >> shift;
}

/** The owner's addresses; Cloudflare sets CF-Connecting-IP, a client cannot. */
function isDebugClient(request: Request, env: Env): boolean {
  if (env.DEBUG_UI !== "true") return false;
  const ip = request.headers.get("CF-Connecting-IP")?.trim();
  if (!ip) return false;
  return (env.DEBUG_IPS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .some((entry) => ipAllowed(ip, entry));
}

interface ChatBody {
  system?: unknown;
  user?: unknown;
  maxTokens?: unknown;
}

/** A routing hint OpenCode expects; only safe values are forwarded. */
const SESSION = /^[A-Za-z0-9._:-]{8,128}$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const MAX_LLM_BODY_BYTES = 256 * 1024;
const MAX_LLM_SYSTEM_CHARS = 64_000;
const MAX_LLM_USER_CHARS = 128_000;
const MAX_LLM_TOKENS = 32_000;
const MAX_ATS_BODY_BYTES = 64 * 1024;
const MAX_JOOBLE_BODY_BYTES = 2048;
const MAX_ANALYTICS_BODY_BYTES = 512;

const DAILY_DEFAULTS = { llm: 1000, adzuna: 300, jooble: 100 } as const;
const DAILY_TOKEN_DEFAULT = 2_000_000;

/** Read a request body without buffering more than `maxBytes`. */
async function readLimitedText(request: Request, maxBytes: number): Promise<string | Response> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > maxBytes) {
      return json({ error: "body too large" }, 413);
    }
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return json({ error: "body too large" }, 413);
      }
      chunks.push(value);
    }
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function isJsonContentType(request: Request): boolean {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return type === "application/json";
}

/** Reject cross-origin and cross-site browser calls before touching upstream. */
function browserRequestAllowed(request: Request, url: URL): Response | null {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== url.origin) {
    return json({ error: "forbidden" }, 403);
  }
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") {
    return json({ error: "forbidden" }, 403);
  }
  return null;
}

/** Normalize a caller address to a stable limiter key; IPv6 uses the /64 prefix. */
function limiterAddress(raw: string): string {
  const value = raw.trim();
  if (!value) return "unknown";
  const parsed = ipBits(value);
  if (!parsed || parsed.family === 4) return value;
  return `v6:${(parsed.bits >> 64n).toString(16)}::/64`;
}

function missing(name: string): Response {
  logEvent("worker_misconfigured", { status: 503, reason: name });
  return json({ error: `owner mode is not configured: ${name} is missing` }, 503);
}

/**
 * Count owner-funded requests per address and day. The limiter is a Durable
 * Object, so concurrent requests cannot race past the threshold. A 429 tells
 * the page to fall back to the user's own key.
 */
function parseLimit(
  raw: string | undefined,
  fallback: number,
  reason: string,
  route: string,
): number | Response {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    logEvent("worker_misconfigured", { route, status: 503, reason });
    return json({ error: "owner rate limit is not configured" }, 503);
  }
  return Number(trimmed);
}

async function dailyLimit(
  request: Request,
  env: Env,
  kind: "llm" | "adzuna" | "jooble",
  reserveTokens = 0,
): Promise<Response | null> {
  const ownerKey =
    kind === "llm"
      ? env.OWNER_LLM_KEY
      : kind === "adzuna"
        ? env.ADZUNA_APP_KEY
        : env.JOOBLE_KEY;
  if (!ownerKey) return null;
  const route =
    kind === "llm" ? "/api/llm" : kind === "adzuna" ? "/api/adzuna" : "/api/jooble";
  const raw =
    kind === "llm"
      ? env.OWNER_LLM_DAILY
      : kind === "adzuna"
        ? env.OWNER_ADZUNA_DAILY
        : env.OWNER_JOOBLE_DAILY;
  const limit = parseLimit(raw, DAILY_DEFAULTS[kind], "OWNER_DAILY_LIMIT", route);
  if (limit instanceof Response) return limit;
  // Explicitly disabling the LLM request cap is the documented full opt-out.
  if (kind === "llm" && raw?.trim() === "0") return null;
  if (limit === 0 && kind !== "llm") return null;

  let tokenLimit = 0;
  if (kind === "llm") {
    const parsed = parseLimit(
      env.OWNER_LLM_DAILY_TOKENS,
      DAILY_TOKEN_DEFAULT,
      "OWNER_LLM_DAILY_TOKENS",
      route,
    );
    if (parsed instanceof Response) return parsed;
    tokenLimit = parsed;
  }
  if (limit === 0 && tokenLimit === 0) return null;
  if (!env.RUN_LIMIT) {
    logEvent("worker_misconfigured", { route, status: 503, reason: "RUN_LIMIT" });
    return json({ error: "owner rate limiter is not configured" }, 503);
  }

  const ip = limiterAddress(request.headers.get("cf-connecting-ip") ?? "");
  const stub = env.RUN_LIMIT.get(env.RUN_LIMIT.idFromName(ip));
  const params = new URLSearchParams({
    kind,
    limit: String(limit),
    ...(kind === "llm"
      ? { tokenLimit: String(tokenLimit), tokens: String(Math.max(0, Math.round(reserveTokens))) }
      : {}),
  });
  const res = await stub.fetch(`https://rate-limit/?${params.toString()}`);
  if (!res.ok) {
    logEvent("daily_limit", {
      route,
      operation: kind,
      status: res.status,
    });
    const headers = new Headers(res.headers);
    headers.set("cache-control", "no-store");
    return new Response(res.body, { status: res.status, headers });
  }
  return null;
}

/** Forward the status a retry can act on; other upstream failures stay 502. */
function upstreamFailure(label: string, res: Response): Response {
  const status = res.status === 429 || (res.status >= 500 && res.status < 600) ? res.status : 502;
  logEvent("upstream_error", { operation: label, status, upstreamStatus: res.status });
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) headers.set("retry-after", retryAfter);
  return new Response(JSON.stringify({ error: `${label} HTTP ${res.status}` }), {
    status,
    headers,
  });
}

/** Build the Sentry config for one Worker request, using its market header. */
function sentryInit(request: Request, env: Env) {
  const market = normalizeSentryMarket(request.headers.get("x-jobjade-market"));
  return {
    dsn: env.SENTRY_DSN,
    usDsn: env.SENTRY_DSN_US,
    environment: "production",
    ...(market ? { market } : {}),
  };
}

async function llm(request: Request, env: Env): Promise<Response> {
  const started = Date.now();
  const provider = env.OWNER_LLM_PROVIDER;
  const model = env.OWNER_LLM_MODEL;
  const key = env.OWNER_LLM_KEY;
  if (!provider) return missing("OWNER_LLM_PROVIDER");
  if (!model) return missing("OWNER_LLM_MODEL");
  if (!key) return missing("OWNER_LLM_KEY");

  const rawBody = await readLimitedText(request, MAX_LLM_BODY_BYTES);
  if (rawBody instanceof Response) return rawBody;
  let body: ChatBody;
  try {
    body = JSON.parse(rawBody) as ChatBody;
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "body must be a JSON object" }, 400);
  }
  const system = typeof body.system === "string" ? body.system : "";
  const user = typeof body.user === "string" ? body.user : "";
  if (system.length > MAX_LLM_SYSTEM_CHARS) return json({ error: "system prompt too large" }, 413);
  if (user.length > MAX_LLM_USER_CHARS) return json({ error: "user prompt too large" }, 413);
  const maxTokens = Math.min(
    MAX_LLM_TOKENS,
    Math.max(1, Math.round(Number.isFinite(Number(body.maxTokens)) ? Number(body.maxTokens) : 4096)),
  );
  if (!user) return json({ error: "user is required" }, 400);

  const limited = await dailyLimit(
    request,
    env,
    "llm",
    reserveLlmTokens(system, user, maxTokens),
  );
  if (limited) return limited;

  try {
    if (!isLlmProvider(provider)) {
      return json({ error: `unknown owner provider "${provider}"` }, 503);
    }
    if (provider === "anthropic") {
      const res = await fetch(LLM_PROVIDERS.anthropic.baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature: 0,
          system,
          messages: [{ role: "user", content: user }],
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) {
        return upstreamFailure("anthropic", res);
      }
      const data = (await res.json()) as {
        content?: { type: string; text?: string }[];
        stop_reason?: string;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      return json({
        text: (data.content ?? [])
          .filter((part) => part.type === "text")
          .map((part) => part.text ?? "")
          .join(""),
        model,
        tokensIn: data.usage?.input_tokens ?? 0,
        tokensOut: data.usage?.output_tokens ?? 0,
        finishReason: data.stop_reason,
      });
    }

    const base = LLM_PROVIDERS[provider].baseUrl;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    };
    if (provider === "opencode") {
      headers["user-agent"] = "jobjade/0.1";
      // OpenCode Go routes on this header and rejects a request without it.
      // The page sends one per load; a request from anywhere else gets its own.
      const session = request.headers.get("x-opencode-session") ?? "";
      headers["x-opencode-session"] = SESSION.test(session) ? session : crypto.randomUUID();
    }

    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: maxTokens,
        // Reasoning models can consume the entire JSON budget before writing
        // content; the plan and scoring prompts need the final answer.
        ...(provider === "opencode" ? { thinking: { type: "disabled" } } : {}),
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      return upstreamFailure(provider, res);
    }
    const data = (await res.json()) as {
      model?: string;
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    return json({
      text: data.choices?.[0]?.message?.content ?? "",
      model: data.model ?? model,
      tokensIn: data.usage?.prompt_tokens ?? 0,
      tokensOut: data.usage?.completion_tokens ?? 0,
      finishReason: data.choices?.[0]?.finish_reason,
    });
  } catch (error) {
    await captureSentryError(
      sentryInit(request, env),
      error,
      { source: "cloudflare-worker", operation: "llm", ...(provider ? { phase: provider } : {}) },
    );
    logEvent("worker_error", {
      route: "/api/llm",
      operation: "llm",
      ...(provider ? { provider } : {}),
      status: 502,
      durationMs: Date.now() - started,
    });
    return json({ error: "LLM request failed" }, 502);
  }
}

/**
 * The signed company index.
 *
 * It is built and signed in CI and stored as one object, `{payload, signature}`.
 * The Worker only serves it: no request from a browser can write it, and the
 * page verifies the signature before importing anything.
 */
async function companies(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
  if (!env.COMPANIES) return json({ payload: null, signature: null });
  const market = (url.searchParams.get("market") ?? LEGACY_ROOT_INDEX_MARKET ?? "")
    .trim()
    .toUpperCase();
  if (!isIndexMarket(market)) return json({ payload: null, signature: null });
  try {
    let object = await env.COMPANIES.get(`companies/${market.toLowerCase()}/current.json`);
    // Older deployments only have the legacy small market at the root key.
    if (!object && market === LEGACY_ROOT_INDEX_MARKET) {
      object = await env.COMPANIES.get("companies/current.json");
    }
    if (!object) return json({ payload: null, signature: null });
    return new Response(await object.text(), {
      headers: {
        "content-type": "application/json",
        "cache-control": "public, max-age=300",
      },
    });
  } catch {
    logEvent("index_unavailable", { route: "/api/companies", market, status: 503 });
    return json({ error: "the company index is unavailable" }, 503);
  }
}

const ATS_HOSTS = new Set([
  "jobs.workable.com",
  "apply.workable.com",
  "api.smartrecruiters.com",
]);

function safePathSegment(segment: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(segment) && segment !== "." && segment !== "..";
}

function atsAllowed(url: URL, method: string): boolean {
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  const host = url.hostname;
  if (host === "jobs.workable.com") {
    return method === "GET" && url.pathname === "/api/v1/jobs";
  }
  if (host === "apply.workable.com") {
    const match = /^\/api\/v1\/widget\/accounts\/([^/]+)$/.exec(url.pathname);
    return method === "GET" && Boolean(match && safePathSegment(match[1]));
  }
  if (host === "api.smartrecruiters.com") {
    const match = /^\/v1\/companies\/([^/]+)\/postings(?:\/([^/]+))?$/.exec(url.pathname);
    return (
      method === "GET" &&
      Boolean(
        match &&
          safePathSegment(match[1]) &&
          (match[2] === undefined || safePathSegment(match[2])),
      )
    );
  }
  if (host === "comeet.com" || host.endsWith(".comeet.com")) {
    return method === "GET" && !url.pathname.startsWith("/careers-api/");
  }
  if (/^[a-z0-9-]+\.careers\.hibob\.com$/.test(host)) {
    // The jobs API is JSON; the root page is read only for its title during
    // near-slug discovery verification.
    return method === "GET" && (url.pathname === "/api/job-ad" || url.pathname === "/");
  }
  if (/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(host)) {
    const parts = url.pathname.split("/");
    if (parts[1] !== "wday" || parts[2] !== "cxs") return false;
    if (!safePathSegment(parts[3] ?? "") || !safePathSegment(parts[4] ?? "")) return false;
    if (method === "POST") {
      return parts.length === 6 && parts[5] === "jobs";
    }
    return (
      method === "GET" &&
      parts[5] === "job" &&
      parts.length >= 7 &&
      parts.slice(6).every(safePathSegment)
    );
  }
  return false;
}

function isJsonResponse(response: Response): boolean {
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return type === "application/json" || type.endsWith("+json");
}

const MAX_ATS_PAGE_BYTES = 256 * 1024;

async function readLimitedResponseText(response: Response, limit: number): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** A narrow proxy for allowlisted ATS JSON APIs plus HiBob/Comeet discovery pages. */
async function ats(request: Request, env: Env): Promise<Response> {
  const started = Date.now();
  const target = new URL(request.url).searchParams.get("url") ?? "";
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return json({ error: "url is required" }, 400);
  }
  const post = request.method === "POST";
  if (!atsAllowed(url, request.method)) {
    return json({ error: "host or path is not allowed" }, 400);
  }

  const hibobPage =
    /^[a-z0-9-]+\.careers\.hibob\.com$/.test(url.hostname) && url.pathname === "/";
  const comeetPage =
    (url.hostname === "comeet.com" || url.hostname.endsWith(".comeet.com")) &&
    !url.pathname.startsWith("/careers-api/");
  const headers: Record<string, string> = {
    accept: hibobPage || comeetPage ? "text/html" : "application/json",
    "user-agent": "jobjade/0.1",
  };
  if (post) headers["content-type"] = "application/json";
  if (url.hostname.endsWith(".careers.hibob.com")) {
    headers.companyidentifier = url.hostname.split(".")[0];
  }

  let bodyText: string | undefined;
  if (post) {
    const rawBody = await readLimitedText(request, MAX_ATS_BODY_BYTES);
    if (rawBody instanceof Response) return rawBody;
    try {
      JSON.parse(rawBody);
    } catch {
      return json({ error: "body must be JSON" }, 400);
    }
    bodyText = rawBody;
  }

  try {
    const res = await fetch(url.toString(), {
      method: post ? "POST" : "GET",
      headers,
      body: bodyText,
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status >= 300 && res.status < 400) {
      return json({ error: "upstream redirect is not allowed" }, 502);
    }
    if (hibobPage || comeetPage) {
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!res.ok || type !== "text/html") {
        logEvent("upstream_error", { operation: "ats", route: "/api/ats", status: 502, upstreamStatus: res.status });
        return json({ error: "upstream returned non-HTML" }, 502);
      }
      const html = await readLimitedResponseText(res, MAX_ATS_PAGE_BYTES);
      if (html === null) return json({ error: "upstream page too large" }, 502);
      return new Response(html, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    if (!isJsonResponse(res)) {
      logEvent("upstream_error", { operation: "ats", route: "/api/ats", status: 502, upstreamStatus: res.status });
      return json({ error: "upstream returned non-JSON" }, 502);
    }
    const out: Record<string, string> = {
      "content-type": "application/json",
      "cache-control": "no-store",
    };
    const retryAfter = res.headers.get("retry-after");
    if (retryAfter) out["retry-after"] = retryAfter;
    return new Response(await res.text(), { status: res.status, headers: out });
  } catch (error) {
    await captureSentryError(
      sentryInit(request, env),
      error,
      { source: "cloudflare-worker", operation: "ats" },
    );
    logEvent("worker_error", {
      route: "/api/ats",
      operation: "ats",
      status: 502,
      durationMs: Date.now() - started,
    });
    return json({ error: "ATS request failed" }, 502);
  }
}

/** Conservative daily-token reservation: estimated input tokens plus output ceiling. */
function reserveLlmTokens(system: string, user: string, maxTokens: number): number {
  return Math.ceil((system.length + user.length) / 3) + maxTokens;
}

function allowedAdzunaCountries(env: Env): Set<string> | null {
  const raw = env.OWNER_ADZUNA_COUNTRIES ?? "us";
  const values = raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (!values.length || values.some((entry) => !/^[a-z]{2}$/.test(entry))) return null;
  return new Set(values);
}

/** A narrow Adzuna country-feed proxy; keys stay in Worker secrets. */
async function adzunaProxy(request: Request, env: Env, url: URL): Promise<Response> {
  const started = Date.now();
  const appId = env.ADZUNA_APP_ID;
  const appKey = env.ADZUNA_APP_KEY;
  if (!appId || !appKey) {
    logEvent("worker_misconfigured", {
      route: "/api/adzuna",
      status: 503,
      reason: appId ? "ADZUNA_APP_KEY" : "ADZUNA_APP_ID",
    });
    return json({ error: "Adzuna is not configured" }, 503);
  }
  const country = (url.searchParams.get("country") ?? "").trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) return json({ error: "country must be a two-letter code" }, 400);
  const countries = allowedAdzunaCountries(env);
  if (!countries) {
    logEvent("worker_misconfigured", {
      route: "/api/adzuna",
      status: 503,
      reason: "OWNER_ADZUNA_COUNTRIES",
    });
    return json({ error: "Adzuna feed routing is not configured" }, 503);
  }
  if (!countries.has(country)) {
    return json({ error: "country is not enabled for this feed" }, 400);
  }
  const pageRaw = url.searchParams.get("page") ?? "1";
  if (!/^\d+$/.test(pageRaw)) return json({ error: "page must be an integer from 1 to 10" }, 400);
  const page = Number(pageRaw);
  if (page < 1 || page > 10) return json({ error: "page must be an integer from 1 to 10" }, 400);

  const upstream = new URL(`https://api.adzuna.com/v1/api/jobs/${country}/search/${page}`);
  upstream.searchParams.set("app_id", appId);
  upstream.searchParams.set("app_key", appKey);
  upstream.searchParams.set("results_per_page", "50");
  upstream.searchParams.set("content-type", "application/json");

  try {
    const res = await fetch(upstream.toString(), {
      headers: { accept: "application/json", "user-agent": "jobjade/0.1" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return upstreamFailure("adzuna", res);
    }
    return new Response(await res.text(), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch (error) {
    // Never send the raw fetch error: it may contain the upstream URL and keys.
    const safeError = new Error(`Adzuna upstream request failed: ${(error as Error).name}`);
    await captureSentryError(sentryInit(request, env), safeError, {
      source: "cloudflare-worker",
      operation: "adzuna",
    });
    logEvent("worker_error", {
      route: "/api/adzuna",
      operation: "adzuna",
      status: 502,
      durationMs: Date.now() - started,
    });
    return json({ error: "Adzuna request failed" }, 502);
  }
}

/** A narrow Jooble keyword-feed proxy; the key stays in Worker secrets. */
async function joobleProxy(request: Request, env: Env): Promise<Response> {
  const started = Date.now();
  const key = env.JOOBLE_KEY;
  if (!key) {
    logEvent("worker_misconfigured", {
      route: "/api/jooble",
      status: 503,
      reason: "JOOBLE_KEY",
    });
    return json({ error: "Jooble is not configured" }, 503);
  }
  const raw = await readLimitedText(request, MAX_JOOBLE_BODY_BYTES);
  if (raw instanceof Response) return raw;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return json({ error: "body must be a JSON object" }, 400);
  }
  const body = value as Record<string, unknown>;
  for (const name of Object.keys(body)) {
    if (!["keywords", "location", "page"].includes(name)) {
      return json({ error: "unknown field" }, 400);
    }
  }
  const keywords = typeof body.keywords === "string" ? body.keywords.trim() : "";
  const location = typeof body.location === "string" ? body.location.trim() : "";
  if (!keywords || keywords.length > 120) return json({ error: "invalid keywords" }, 400);
  if (!location || location.length > 120) return json({ error: "invalid location" }, 400);
  const pageRaw = body.page ?? 1;
  if (typeof pageRaw !== "number" || !Number.isInteger(pageRaw) || pageRaw < 1 || pageRaw > 10) {
    return json({ error: "page must be an integer from 1 to 10" }, 400);
  }

  try {
    const res = await fetch(`https://jooble.org/api/${encodeURIComponent(key)}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "jobjade/0.1",
      },
      body: JSON.stringify({ keywords, location, page: pageRaw }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return upstreamFailure("jooble", res);
    }
    return new Response(await res.text(), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch (error) {
    const safeError = new Error(`Jooble upstream request failed: ${(error as Error).name}`);
    await captureSentryError(sentryInit(request, env), safeError, {
      source: "cloudflare-worker",
      operation: "jooble",
    });
    logEvent("worker_error", {
      route: "/api/jooble",
      operation: "jooble",
      status: 502,
      durationMs: Date.now() - started,
    });
    return json({ error: "Jooble request failed" }, 502);
  }
}

const ANALYTICS_LIMIT_PER_MINUTE = 60;
const analyticsBuckets = new Map<string, { count: number; resetAt: number }>();

/** Per-isolate burst control; the key is never stored or logged. */
function analyticsAllowed(ip: string, now = Date.now()): boolean {
  if (!ip) return false;
  if (analyticsBuckets.size >= 5000) {
    for (const [key, value] of analyticsBuckets) {
      if (value.resetAt <= now) analyticsBuckets.delete(key);
    }
    if (analyticsBuckets.size >= 5000) return false;
  }
  const bucket = analyticsBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    analyticsBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= ANALYTICS_LIMIT_PER_MINUTE) return false;
  bucket.count += 1;
  return true;
}

/**
 * Store one anonymous aggregate event. Only the shared allowlist is accepted;
 * free-form text, unknown fields and cross-origin posts are rejected.
 */
async function analyticsEvent(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  const origin = request.headers.get("origin");
  if (!origin || origin !== url.origin) return json({ error: "forbidden" }, 403);
  if (!isJsonContentType(request)) return json({ error: "body must be JSON" }, 415);
  const rawIp = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  if (!rawIp || !analyticsAllowed(limiterAddress(rawIp))) {
    return json({ error: "too many events" }, 429);
  }
  const rawBody = await readLimitedText(request, MAX_ANALYTICS_BODY_BYTES);
  if (rawBody instanceof Response) return rawBody;
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }
  const payload = parseAnalyticsPayload(value);
  if (!payload) {
    logEvent("analytics_rejected", { route: "/api/analytics", status: 400, reason: "invalid_event" });
    return json({ error: "invalid event" }, 400);
  }
  env.ANALYTICS?.writeDataPoint({
    blobs: [payload.event, payload.locale ?? "", payload.mode ?? "", payload.result ?? ""],
    doubles: [1],
    indexes: [payload.event],
  });
  return new Response(null, {
    status: 204,
    headers: { "cache-control": "no-store" },
  });
}

const CANONICAL_HOST = "jobjade.com";

const NOINDEX_HEADERS: Record<string, string> = {
  "X-Robots-Tag": "noindex, nofollow",
};

/** Copy a response with extra headers; the body stream is passed through. */
function withHeaders(response: Response, extra: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function apiResponse(response: Response): Response {
  return withHeaders(response, API_HEADERS);
}

function htmlHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=0, must-revalidate", ...extra };
}

function assetRequest(url: URL, pathname: string, request: Request): Request {
  const target = new URL(url.toString());
  target.pathname = pathname;
  const init: RequestInit = {
    method: "GET",
    headers: request.headers,
  };
  return new Request(target.toString(), init);
}

async function notFound(url: URL, env: Env, request: Request): Promise<Response> {
  const page = await env.ASSETS.fetch(assetRequest(url, "/404.html", request));
  const response = new Response(page.body, {
    status: 404,
    statusText: "Not Found",
    headers: new Headers({
      "content-type": "text/html; charset=utf-8",
      ...SECURITY_HEADERS,
      ...NOINDEX_HEADERS,
      "Cache-Control": "public, max-age=0, must-revalidate",
    }),
  });
  return response;
}

/** Social preview crawlers need the root metadata without the search noindex header. */
const PREVIEW_CRAWLER =
  /LinkedInBot|Twitterbot|facebookexternalhit|Facebot|Slackbot|Discordbot|TelegramBot|WhatsApp|SkypeUriPreview|Pinterestbot|redditbot/i;

async function serveApp(url: URL, env: Env, request: Request): Promise<Response> {
  let response = await env.ASSETS.fetch(request);
  if (response.status === 404) {
    response = await env.ASSETS.fetch(assetRequest(url, "/index.html", request));
  }
  if (response.status === 404) {
    return withHeaders(response, {
      ...SECURITY_HEADERS,
      ...APP_ISOLATION_HEADERS,
      ...NOINDEX_HEADERS,
    });
  }
  const previewCrawler = PREVIEW_CRAWLER.test(request.headers.get("user-agent") ?? "");
  const result = withHeaders(response, {
    ...SECURITY_HEADERS,
    ...APP_ISOLATION_HEADERS,
    ...(previewCrawler ? {} : NOINDEX_HEADERS),
    "Cache-Control": "public, max-age=0, must-revalidate",
  });
  // `_headers` adds X-Robots-Tag to the asset response itself; strip it for
  // social preview crawlers instead of only skipping our header.
  if (previewCrawler) result.headers.delete("x-robots-tag");
  return result;
}

async function handleFetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.hostname !== CANONICAL_HOST && !local) {
      return Response.redirect(`https://${CANONICAL_HOST}${url.pathname}${url.search}`, 301);
    }
    if (!local && url.protocol !== "https:") {
      return Response.redirect(`https://${CANONICAL_HOST}${url.pathname}${url.search}`, 301);
    }

    const redirectPath = staticPathRedirect(url.pathname);
    if (redirectPath) {
      return Response.redirect(`${url.origin}${redirectPath}${url.search}`, 301);
    }

    if (url.pathname === "/api/health") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return apiResponse(json({ error: "method not allowed" }, 405));
      }
      return apiResponse(
        withHeaders(json({ ok: true, ...(env.APP_VERSION ? { release: env.APP_VERSION } : {}) }), {
          "Cache-Control": "no-store",
        }),
      );
    }
    if (url.pathname === "/api/analytics") {
      return apiResponse(await analyticsEvent(request, env, url));
    }
    if (url.pathname === "/api/llm") {
      if (request.method !== "POST") return apiResponse(json({ error: "method not allowed" }, 405));
      const forbidden = browserRequestAllowed(request, url);
      if (forbidden) return apiResponse(forbidden);
      if (!isJsonContentType(request)) return apiResponse(json({ error: "body must be JSON" }, 415));
      return apiResponse(await llm(request, env));
    }
    if (url.pathname === "/debug") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return apiResponse(json({ error: "method not allowed" }, 405));
      }
      return withHeaders(json({ debug: isDebugClient(request, env) }), {
        ...SECURITY_HEADERS,
        ...API_HEADERS,
        "Cache-Control": "no-store",
      });
    }
    if (url.pathname === "/api/companies") return apiResponse(await companies(request, env, url));
    if (url.pathname === "/api/geo") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return apiResponse(json({ error: "method not allowed" }, 405));
      }
      const raw = (request.headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
      const country = /^[A-Z]{2}$/.test(raw) && raw !== "XX" && raw !== "T1" ? raw : null;
      return apiResponse(
        withHeaders(json({ country }), { "Cache-Control": "no-store" }),
      );
    }
    if (url.pathname === "/api/adzuna") {
      if (request.method !== "GET") return apiResponse(json({ error: "method not allowed" }, 405));
      const forbidden = browserRequestAllowed(request, url);
      if (forbidden) return apiResponse(forbidden);
      const limited = await dailyLimit(request, env, "adzuna");
      if (limited) return apiResponse(limited);
      return apiResponse(await adzunaProxy(request, env, url));
    }
    if (url.pathname === "/api/jooble") {
      if (request.method !== "POST") return apiResponse(json({ error: "method not allowed" }, 405));
      const forbidden = browserRequestAllowed(request, url);
      if (forbidden) return apiResponse(forbidden);
      if (!isJsonContentType(request)) return apiResponse(json({ error: "body must be JSON" }, 415));
      const limited = await dailyLimit(request, env, "jooble");
      if (limited) return apiResponse(limited);
      return apiResponse(await joobleProxy(request, env));
    }
    if (url.pathname === "/api/ats") {
      if (request.method !== "GET" && request.method !== "POST") {
        return apiResponse(json({ error: "method not allowed" }, 405));
      }
      const forbidden = browserRequestAllowed(request, url);
      if (forbidden) return apiResponse(forbidden);
      if (request.method === "POST" && !isJsonContentType(request)) {
        return apiResponse(json({ error: "body must be JSON" }, 415));
      }
      return apiResponse(await ats(request, env));
    }
    if (isApiPath(url.pathname)) {
      return apiResponse(json({ error: "not found" }, 404));
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return withHeaders(json({ error: "method not allowed" }, 405), {
        ...SECURITY_HEADERS,
        ...API_HEADERS,
        "Allow": "GET, HEAD",
      });
    }

    if (isAppPath(url.pathname)) {
      return serveApp(url, env, request);
    }

    if (isStaticRoute(url.pathname)) {
      const response = await env.ASSETS.fetch(request);
      if (response.status === 404) return notFound(url, env, request);
      return withHeaders(
        response,
        htmlHeaders(isDraftRoute(url.pathname) ? NOINDEX_HEADERS : {}),
      );
    }

    const response = await env.ASSETS.fetch(request);
    if (response.status === 404) return notFound(url, env, request);
    const versioned = url.searchParams.has("v");
    const immutable = url.pathname.startsWith("/assets/") || versioned;
    const cache = immutable
      ? "public, max-age=31536000, immutable"
      : url.pathname === "/site.css" || url.pathname === "/theme.js"
        ? "public, max-age=0, must-revalidate"
        : "public, max-age=3600";
    return withHeaders(response, {
      ...SECURITY_HEADERS,
      ...(url.pathname.startsWith("/assets/") ? APP_ISOLATION_HEADERS : {}),
      "Cache-Control": cache,
    });
}

let sampledRequests = 0;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const started = Date.now();
    const pathname = new URL(request.url).pathname;
    try {
      const response = await handleFetch(request, env);
      if (response.status >= 400) {
        logEvent("request_error", {
          route: pathname,
          status: response.status,
          durationMs: Date.now() - started,
        });
      } else if (++sampledRequests % 50 === 0) {
        logEvent("request_ok", {
          route: pathname,
          status: response.status,
          durationMs: Date.now() - started,
        });
      }
      return response;
    } catch (error) {
      await captureSentryError(
        sentryInit(request, env),
        error,
        { source: "cloudflare-worker", operation: "fetch", route: pathname },
      );
      logEvent("worker_error", {
        route: pathname,
        operation: "fetch",
        status: 500,
        durationMs: Date.now() - started,
      });
      return apiResponse(json({ error: "internal error" }, 500));
    }
  },
};

export { RunLimit } from "./run-limit.ts";
