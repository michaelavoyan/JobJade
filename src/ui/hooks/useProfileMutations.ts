import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import {
  keys,
  profileWriteKey,
  profileWriteScopes,
  type ProfileWriteScope,
} from "../state/queries.ts";
import { useResultsStore } from "../state/results.ts";

/**
 * Profile writes all invalidate the same read and share the ["profile"]
 * mutation-key prefix that `useBusy` matches, so controls disable while any
 * write is in flight without each page tracking its own busy flag. A scoped
 * write adds its scope as the second key so `useBusy(scope)` can keep the
 * owning control live while its own queued save runs.
 */
function useProfileMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
  options: { onSuccess?: () => void; scope?: ProfileWriteScope } = {},
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: profileWriteKey(options.scope),
    mutationFn,
    onSuccess: () => {
      options.onSuccess?.();
      void queryClient.invalidateQueries({ queryKey: keys.state });
    },
  });
}

export function useCvUpload() {
  const controller = useRef<AbortController | null>(null);
  // The scores on screen were computed from the previous CV.
  const mutation = useProfileMutation(
    (file: File) => {
      controller.current = new AbortController();
      return api.uploadCv(file, controller.current.signal);
    },
    { onSuccess: () => useResultsStore.getState().mark() },
  );
  return { mutation, cancel: () => controller.current?.abort() };
}

export function useMarketChange() {
  return useProfileMutation((market: string) => api.setMarket(market));
}

export function useInterestsSave() {
  return useProfileMutation((interests: string[]) => api.setInterests(interests), {
    scope: profileWriteScopes.interests,
  });
}

export function useRegionsSave() {
  const queryClient = useQueryClient();
  return useProfileMutation((regions: string[]) => api.setRegions(regions), {
    scope: profileWriteScopes.regions,
    onSuccess: () => {
      // The job list is filtered by the selected areas on the backend.
      void queryClient.invalidateQueries({ queryKey: keys.jobsRoot });
    },
  });
}

export function useRemoteAbroadSave() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["profile"],
    mutationFn: (remoteAbroad: boolean) => api.setRemoteAbroad(remoteAbroad),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.state });
      void queryClient.invalidateQueries({ queryKey: keys.jobsRoot });
    },
  });
}
