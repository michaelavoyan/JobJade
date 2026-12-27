import { setActiveMarket } from "../../shared/market.ts";
import type {
  CvResponse,
  DecisionsResponse,
  DiscoverResponse,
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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new ApiError(res.status, await messageOf(res));
  return (await res.json()) as T;
}

function getJson<T>(url: string): Promise<T> {
  return request<T>(url);
}

function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return request<T>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

export const api = {
  getState: async (): Promise<StateResponse> => {
    const state = await getJson<StateResponse>("/api/state");
    setActiveMarket(state.market?.country);
    return state;
  },

  getJobs: (options: {
    min?: number;
    q?: string;
    remote?: boolean;
    limit?: number;
  } = {}): Promise<JobsResponse> => {
    const params = new URLSearchParams();
    if (options.min !== undefined) params.set("min", String(options.min));
    if (options.q) params.set("q", options.q);
    if (options.remote) params.set("remote", "1");
    params.set("limit", String(options.limit ?? 300));
    return getJson(`/api/jobs?${params.toString()}`);
  },

  getDecisions: (): Promise<DecisionsResponse> => getJson("/api/decisions"),

  getLearning: (): Promise<LearningResponse> => getJson("/api/learning"),

  feedback: (jobId: string, label: Stage, note?: string) =>
    postJson("/api/feedback", { jobId, label, note }),

  undo: (jobId: string) => postJson("/api/undo", { jobId }),

  undoAll: () => postJson("/api/undo", { all: true }),

  uploadCv: (file: File, signal?: AbortSignal): Promise<CvResponse> =>
    request<CvResponse>(`/api/cv?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      body: file,
      signal,
    }),

  reset: (): Promise<{ ok: boolean }> => postJson("/api/reset", {}),

  syncCompanies: (): Promise<{ boards: number; builtAt?: string; reason?: string }> =>
    postJson("/api/companies/sync", {}),

  discoverCompany: (
    url: string,
    name?: string,
    signal?: AbortSignal,
  ): Promise<DiscoverResponse> =>
    postJson<DiscoverResponse>("/api/discover", { url, ...(name ? { name } : {}) }, signal),


  setMarket: async (market: string): Promise<MarketResponse> => {
    const response = await postJson<MarketResponse>("/api/market", { market });
    setActiveMarket(response.market.country);
    return response;
  },

  setInterests: (interests: string[]): Promise<InterestsResponse> =>
    postJson("/api/interests", { interests }),

  setRegions: (regions: string[]): Promise<RegionsResponse> =>
    postJson("/api/regions", { regions }),

  setRemoteAbroad: (remoteAbroad: boolean): Promise<RemoteAbroadResponse> =>
    postJson("/api/remote-abroad", { remoteAbroad }),

  setConstraint: (id: string, status: "confirmed" | "rejected") =>
    postJson("/api/learning/constraint", { id, status }),

  getSettings: (): Promise<SettingsView> => getJson("/api/settings"),

  saveSettings: (settings: {
    provider?: string;
    llmKey?: string;
    model?: string;
  }): Promise<SettingsView> => postJson("/api/settings", settings),

  exportData: async (): Promise<Blob> => {
    const res = await fetch("/api/export");
    if (!res.ok) throw new ApiError(res.status, await messageOf(res));
    return res.blob();
  },

  importData: async (file: File): Promise<{ ok: true }> => {
    const res = await fetch("/api/import", { method: "POST", body: file });
    if (!res.ok) throw new ApiError(res.status, await messageOf(res));
    return (await res.json()) as { ok: true };
  },
};
