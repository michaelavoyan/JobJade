import { useCallback } from "react";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import type { SyncResponse } from "../../shared/api.ts";
import { api } from "../api/client.ts";
import { keys } from "../state/queries.ts";

/** Shared mutation key so every sync entry point sees the same pending state. */
export const SYNC_COMPANIES_MUTATION_KEY = ["companies", "sync"] as const;

/**
 * One signed-index sync mutation for the page. The hook invalidates the state
 * query after a newer snapshot merges; a second caller while one is pending
 * gets null instead of starting a parallel sync.
 */
export function useSyncCompanies() {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: SYNC_COMPANIES_MUTATION_KEY,
    mutationFn: () => api.syncCompanies(),
    onSuccess: async (result) => {
      if (result.updated) {
        await queryClient.invalidateQueries({ queryKey: keys.state });
      }
    },
  });
  const syncing = useIsMutating({ mutationKey: SYNC_COMPANIES_MUTATION_KEY }) > 0;
  const sync = useCallback(async (): Promise<SyncResponse | null> => {
    if (queryClient.isMutating({ mutationKey: SYNC_COMPANIES_MUTATION_KEY }) > 0) {
      return null;
    }
    return mutation.mutateAsync();
  }, [mutation, queryClient]);
  return { sync, syncing };
}
