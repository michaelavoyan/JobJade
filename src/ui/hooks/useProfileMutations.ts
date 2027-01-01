import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { keys } from "../state/queries.ts";
import { useResultsStore } from "../state/results.ts";

/**
 * Profile writes all invalidate the same read. They share a mutation key so a
 * step can disable its controls while any change is in flight, instead of the
 * page tracking a "busy" boolean by hand.
 */
function useProfileMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
  options: { onSuccess?: () => void; scope?: string } = {},
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: options.scope ? ["profile", options.scope] : ["profile"],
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
    scope: "interests",
  });
}

export function useRegionsSave() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["profile", "regions"],
    mutationFn: (regions: string[]) => api.setRegions(regions),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.state });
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
