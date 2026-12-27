/** Canonical `/api/*` route contract shared by the browser bridge and Node server. */
export const RUN_ACTIONS = ["scan", "follow", "run"] as const;
export type RunAction = (typeof RUN_ACTIONS)[number];

export function isRunAction(value: string): value is RunAction {
  return (RUN_ACTIONS as readonly string[]).includes(value);
}

export type ApiRouteKind = "none" | "json" | "raw" | "download" | "stream";

export interface ApiRoute {
  method: "GET" | "POST";
  path: string;
  kind: ApiRouteKind;
}

export const API_ROUTES: readonly ApiRoute[] = [
  { method: "GET", path: "/api/state", kind: "none" },
  { method: "GET", path: "/api/jobs", kind: "none" },
  { method: "GET", path: "/api/health", kind: "none" },
  { method: "GET", path: "/api/decisions", kind: "none" },
  { method: "GET", path: "/api/learning", kind: "none" },
  { method: "GET", path: "/api/companies", kind: "none" },
  { method: "GET", path: "/api/settings", kind: "none" },
  { method: "GET", path: "/api/export", kind: "download" },
  { method: "GET", path: "/api/run", kind: "stream" },
  { method: "POST", path: "/api/reset", kind: "json" },
  { method: "POST", path: "/api/cv", kind: "raw" },
  { method: "POST", path: "/api/market", kind: "json" },
  { method: "POST", path: "/api/field", kind: "json" },
  { method: "POST", path: "/api/regions", kind: "json" },
  { method: "POST", path: "/api/remote-abroad", kind: "json" },
  { method: "POST", path: "/api/interests", kind: "json" },
  { method: "POST", path: "/api/learning/constraint", kind: "json" },
  { method: "POST", path: "/api/feedback", kind: "json" },
  { method: "POST", path: "/api/undo", kind: "json" },
  { method: "POST", path: "/api/discover", kind: "json" },
  { method: "POST", path: "/api/companies/sync", kind: "json" },
  { method: "POST", path: "/api/settings", kind: "json" },
  { method: "POST", path: "/api/import", kind: "raw" },
] as const;

export function apiRoute(method: string, pathname: string): ApiRoute | undefined {
  return API_ROUTES.find((route) => route.method === method && route.path === pathname);
}
