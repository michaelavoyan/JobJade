import { QueryClient } from "@tanstack/react-query";
import { MIN_DISPLAY_SCORE } from "../../shared/score.ts";

/** Scopes for profile writes whose owning control stays live during its save. */
export const profileWriteScopes = {
  regions: "regions",
  interests: "interests",
} as const;

export type ProfileWriteScope = (typeof profileWriteScopes)[keyof typeof profileWriteScopes];

/** Profile writes share the root key; `useBusy` matches it by prefix. */
export function profileWriteKey(scope?: ProfileWriteScope) {
  return scope ? (["profile", scope] as const) : (["profile"] as const);
}

/** Every server read the page performs. One place, so invalidation can name it. */
export const keys = {
  state: ["state"] as const,
  settings: ["settings"] as const,
  jobsRoot: ["jobs"] as const,
  jobs: (min = MIN_DISPLAY_SCORE, q = "", remote = false, hybrid = false) =>
    ["jobs", min, q, remote, hybrid] as const,
  decisions: ["decisions"] as const,
  decisionSearch: (query: string) => ["decisions", "search", query] as const,
  learning: ["learning"] as const,
};

/** What a decision changes. Kept here rather than repeated in components. */
const afterDecision = [
  keys.jobsRoot,
  keys.decisions,
  keys.learning,
  keys.state,
] as const;

/** What a run changes. */
export const afterRun = afterDecision;

/** Marks everything a decision touches as stale. One call, one list. */
export function invalidateAfterDecision(queryClient: QueryClient): void {
  for (const key of afterDecision) {
    void queryClient.invalidateQueries({ queryKey: key });
  }
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // The server sends no-store; a cache older than a moment would be a lie.
        staleTime: 0,
        gcTime: 5 * 60_000,
        retry: 1,
        refetchOnWindowFocus: true,
      },
      mutations: { retry: 0 },
    },
  });
}
