import { setActiveMarket } from "../../shared/market.ts";
import type { AnalyticsPayload } from "../../shared/analytics.ts";
import {
  parseCvResponse,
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
  DecisionsResponse,
  InterestsResponse,
  JobsResponse,
  LearningResponse,
  MarketResponse,
  RegionsResponse,
  RemoteAbroadResponse,
  SettingsView,
  Stage,
  StateResponse,
} from "../../shared/api.ts";

/** A failed request, with the server's own message when it gave one. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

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

async function request<T>(
  url: string,
  parse: (value: unknown) => T,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new ApiError(res.status, await messageOf(res));
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error("invalid JSON response");
  }
  return parse(body);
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
      limit?: number;
    } = {},
    signal?: AbortSignal,
  ): Promise<JobsResponse> => {
    const params = new URLSearchParams();
    if (options.min !== undefined) params.set("min", String(options.min));
    if (options.q) params.set("q", options.q);
    if (options.remote) params.set("remote", "1");
    params.set("limit", String(options.limit ?? 300));
    return getJson(`/api/jobs?${params.toString()}`, parseJobsResponse, signal);
  },

  getDecisions: (signal?: AbortSignal): Promise<DecisionsResponse> =>
    getJson("/api/decisions", parseDecisionsResponse, signal),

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
    ),

  reset: (signal?: AbortSignal): Promise<{ ok: true }> =>
    postJson("/api/reset", {}, parseOkResponse, signal),

  syncCompanies: (signal?: AbortSignal): Promise<{
    boards: number;
    builtAt?: string;
    reason?: string;
  }> => postJson("/api/companies/sync", {}, parseSyncResponse, signal),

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
    const res = await fetch("/api/export", signal ? { signal } : undefined);
    if (!res.ok) throw new ApiError(res.status, await messageOf(res));
    return res.blob();
  },

  importData: async (file: File, signal?: AbortSignal): Promise<{ ok: true }> => {
    const res = await fetch("/api/import", {
      method: "POST",
      body: file,
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw new ApiError(res.status, await messageOf(res));
    return parseOkResponse(await res.json());
  },

  sendAnalytics: async (payload: AnalyticsPayload): Promise<void> => {
    try {
      const signal = AbortSignal.timeout(5_000);
      await fetch("/api/analytics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
        signal,
      });
    } catch {
      /* analytics never affects the product */
    }
  },
};
