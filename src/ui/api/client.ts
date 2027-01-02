import { setActiveMarket } from "../../shared/market.ts";
import { INDEX_SYNC_REQUEST_TIMEOUT_MS } from "../../shared/index-sync.ts";
import type { AnalyticsPayload } from "../../shared/analytics.ts";
import {
  parseCvResponse,
  parseDecisionSearchResponse,
  parseDecisionsResponse,
  parseInterestsResponse,
  parseJobsResponse,
  parseLearningResponse,
  parseMarketResponse,
  parseOkResponse,
  parseRegionsResponse,
  parseRemoteAbroadResponse,
  parseSettingsView,
  parseStateResponse,
  parseSyncResponse,
} from "../../shared/api-validate.ts";
import type {
  CvResponse,
  DecisionSearchResponse,
  DecisionsResponse,
  InterestsResponse,
  JobsResponse,
  LearningResponse,
  MarketResponse,
  RegionsResponse,
  RemoteAbroadResponse,
  OkResponse,
  SettingsView,
  Stage,
  StateResponse,
  SyncResponse,
} from "../../shared/api.ts";

export type ApiErrorKind = "http" | "invalid-json" | "invalid-payload";

/** A failed request, with the server's own message when it gave one. */
export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;

  constructor(status: number, message: string, kind: ApiErrorKind = "http") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.kind = kind;
  }
}

/** One timeout policy for every UI transport call. */
export const API_TIMEOUTS = {
  request: 30_000,
  upload: 120_000,
  transfer: 60_000,
  sync: INDEX_SYNC_REQUEST_TIMEOUT_MS,
  analytics: 5_000,
} as const;

async function messageOf(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return `HTTP ${res.status}`;
  try {
    const body = JSON.parse(text) as { error?: unknown };
    if (typeof body.error === "string" && body.error) return body.error;
  } catch {
    /* not JSON: the text itself is the message */
  }
  return text.slice(0, 300);
}

function transportSignal(signal: AbortSignal | null | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** The one fetch path: timeout policy, cancellation and HTTP error decoding. */
async function send(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = API_TIMEOUTS.request,
): Promise<Response> {
  const { signal, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    signal: transportSignal(signal, timeoutMs),
  });
  if (!res.ok) throw new ApiError(res.status, await messageOf(res), "http");
  return res;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new ApiError(res.status, "invalid JSON response", "invalid-json");
  }
}

function validate<T>(res: Response, body: unknown, parse: (value: unknown) => T): T {
  try {
    return parse(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid response";
    throw new ApiError(res.status, message, "invalid-payload");
  }
}

async function request<T>(
  url: string,
  parse: (value: unknown) => T,
  init: RequestInit = {},
  timeoutMs: number = API_TIMEOUTS.request,
): Promise<T> {
  const res = await send(url, init, timeoutMs);
  return validate(res, await readJson(res), parse);
}

function getJson<T>(
  url: string,
  parse: (value: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  return request(url, parse, signal ? { signal } : undefined);
}

function postJson<T>(
  url: string,
  body: unknown,
  parse: (value: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  return request(url, parse, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}
export const api = {
  getState: async (signal?: AbortSignal): Promise<StateResponse> => {
    const state = await getJson("/api/state", parseStateResponse, signal);
    setActiveMarket(state.market?.country);
    return state;
  },

  getJobs: (
    options: {
      min?: number;
      q?: string;
      remote?: boolean;
      hybrid?: boolean;
      limit?: number;
    } = {},
    signal?: AbortSignal,
  ): Promise<JobsResponse> => {
    const params = new URLSearchParams();
    if (options.min !== undefined) params.set("min", String(options.min));
    if (options.q) params.set("q", options.q);
    if (options.remote) params.set("remote", "1");
    if (options.hybrid) params.set("hybrid", "1");
    params.set("limit", String(options.limit ?? 300));
    return getJson(`/api/jobs?${params.toString()}`, parseJobsResponse, signal);
  },

  getDecisions: (signal?: AbortSignal): Promise<DecisionsResponse> =>
    getJson("/api/decisions", parseDecisionsResponse, signal),

  searchDecisions: (query: string, signal?: AbortSignal): Promise<DecisionSearchResponse> =>
    getJson(
      `/api/decisions?q=${encodeURIComponent(query)}`,
      parseDecisionSearchResponse,
      signal,
    ),

  getLearning: (signal?: AbortSignal): Promise<LearningResponse> =>
    getJson("/api/learning", parseLearningResponse, signal),

  feedback: (jobId: string, label: Stage, note?: string, signal?: AbortSignal) =>
    postJson("/api/feedback", { jobId, label, note }, parseOkResponse, signal),

  undo: (jobId: string, signal?: AbortSignal) =>
    postJson("/api/undo", { jobId }, parseOkResponse, signal),

  undoAll: (signal?: AbortSignal) =>
    postJson("/api/undo", { all: true }, parseOkResponse, signal),

  uploadCv: (file: File, signal?: AbortSignal): Promise<CvResponse> =>
    request(
      `/api/cv?name=${encodeURIComponent(file.name)}`,
      parseCvResponse,
      { method: "POST", body: file, ...(signal ? { signal } : {}) },
      API_TIMEOUTS.upload,
    ),

  reset: (signal?: AbortSignal): Promise<OkResponse> =>
    postJson("/api/reset", {}, parseOkResponse, signal),

  syncCompanies: (signal?: AbortSignal): Promise<SyncResponse> =>
    request(
      "/api/companies/sync",
      parseSyncResponse,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        ...(signal ? { signal } : {}),
      },
      API_TIMEOUTS.sync,
    ),

  setMarket: async (market: string, signal?: AbortSignal): Promise<MarketResponse> => {
    const response = await postJson(
      "/api/market",
      { market },
      parseMarketResponse,
      signal,
    );
    setActiveMarket(response.market.country);
    return response;
  },

  setInterests: (interests: string[], signal?: AbortSignal): Promise<InterestsResponse> =>
    postJson("/api/interests", { interests }, parseInterestsResponse, signal),

  setRegions: (regions: string[], signal?: AbortSignal): Promise<RegionsResponse> =>
    postJson("/api/regions", { regions }, parseRegionsResponse, signal),

  setRemoteAbroad: (
    remoteAbroad: boolean,
    signal?: AbortSignal,
  ): Promise<RemoteAbroadResponse> =>
    postJson("/api/remote-abroad", { remoteAbroad }, parseRemoteAbroadResponse, signal),

  setConstraint: (
    id: string,
    status: "confirmed" | "rejected",
    signal?: AbortSignal,
  ) => postJson("/api/learning/constraint", { id, status }, parseOkResponse, signal),

  getSettings: (signal?: AbortSignal): Promise<SettingsView> =>
    getJson("/api/settings", parseSettingsView, signal),

  saveSettings: (
    settings: {
      provider?: string;
      llmKey?: string;
      model?: string;
    },
    signal?: AbortSignal,
  ): Promise<SettingsView> =>
    postJson("/api/settings", settings, parseSettingsView, signal),

  exportData: async (signal?: AbortSignal): Promise<Blob> => {
    const res = await send(
      "/api/export",
      signal ? { signal } : undefined,
      API_TIMEOUTS.transfer,
    );
    return res.blob();
  },

  importData: async (file: File, signal?: AbortSignal): Promise<OkResponse> => {
    const res = await send(
      "/api/import",
      { method: "POST", body: file, ...(signal ? { signal } : {}) },
      API_TIMEOUTS.transfer,
    );
    return validate(res, await readJson(res), parseOkResponse);
  },

  sendAnalytics: async (payload: AnalyticsPayload): Promise<void> => {
    try {
      await send(
        "/api/analytics",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true,
        },
        API_TIMEOUTS.analytics,
      );
    } catch {
      /* analytics never affects the product */
    }
  },
};
