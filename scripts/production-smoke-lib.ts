/**
 * Pure helpers for the production smoke script, exported for offline tests.
 */
import { CANONICAL_ORIGIN } from "../src/shared/seo-routes.ts";

export const PRODUCTION_ORIGIN = CANONICAL_ORIGIN;
export const ALLOWED_API_PATHS = new Set(["/api/health", "/api/geo", "/api/companies"]);

export function resolveProductionOrigin(value?: string): string {
  const configured = (value ?? PRODUCTION_ORIGIN).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error(`PRODUCTION_URL must be ${PRODUCTION_ORIGIN}`);
  }
  if (
    url.protocol !== "https:" ||
    url.origin !== PRODUCTION_ORIGIN ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    throw new Error(`PRODUCTION_URL must be ${PRODUCTION_ORIGIN}`);
  }
  return url.origin;
}

export function assertGetMethod(method?: string): void {
  if (method && method.toUpperCase() !== "GET") {
    throw new Error("production-smoke only allows GET requests");
  }
}

export function resolveMaxIndexAgeHours(value?: string): number {
  const hours = Number(value ?? "192");
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error("MAX_INDEX_AGE_HOURS must be a positive number");
  }
  return hours;
}

/** Return a reason when the browser request must be blocked, else null. */
export function blockedProductionRequest(input: {
  url: string;
  method: string;
  baseOrigin: string;
}): string | null {
  let target: URL;
  try {
    target = new URL(input.url);
  } catch {
    return `invalid URL ${input.url}`;
  }
  const method = input.method.toUpperCase();
  if (method !== "GET") return `${method} ${input.url}`;
  if (target.origin !== input.baseOrigin) return `off-origin ${target.origin}`;
  if (target.pathname.startsWith("/api/") && !ALLOWED_API_PATHS.has(target.pathname)) {
    return `blocked API ${target.pathname}`;
  }
  return null;
}

export interface CompanyIndexCheck {
  ok: boolean;
  detail: string;
}

export function checkCompanyIndexPayload(
  payloadText: string,
  market: string,
  maxAgeHours: number,
  now = Date.now(),
): CompanyIndexCheck {
  let index: {
    version?: unknown;
    market?: unknown;
    builtAt?: unknown;
    boards?: unknown;
  };
  try {
    index = JSON.parse(payloadText) as typeof index;
  } catch {
    return { ok: false, detail: "invalid index JSON" };
  }
  if (!index || typeof index !== "object") return { ok: false, detail: "invalid index payload" };
  const builtAt = typeof index.builtAt === "string" ? Date.parse(index.builtAt) : NaN;
  const boards = Array.isArray(index.boards) ? index.boards.length : 0;
  const ageHours = Number.isFinite(builtAt) ? (now - builtAt) / 3_600_000 : Infinity;
  const ok =
    index.version === 2 &&
    index.market === market &&
    boards > 0 &&
    Number.isFinite(ageHours) &&
    ageHours <= maxAgeHours;
  return {
    ok,
    detail: `market=${String(index.market ?? "none")} boards=${boards} ageHours=${Number.isFinite(ageHours) ? ageHours.toFixed(1) : "invalid"} maxHours=${maxAgeHours}`,
  };
}
