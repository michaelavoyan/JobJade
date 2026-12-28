import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Stage } from "../../shared/api.ts";
import { api } from "../api/client.ts";
import { invalidateAfterDecision, keys } from "../state/queries.ts";
import { useToastStore } from "../state/toast.ts";
import { useLocaleStore, translate } from "../i18n/index.ts";

/** Every posting the user has labelled, with the stage it reached. */
export function useDecisions() {
  return useQuery({
    queryKey: keys.decisions,
    queryFn: api.getDecisions,
  });
}

export function useRestoreDecision() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const locale = useLocaleStore((state) => state.locale);
  const tr = (key: string, vars?: Record<string, string | number>) =>
    translate(locale, key, vars);

  return useMutation({
    mutationFn: (jobId: string) => api.undo(jobId),
    onError: () =>
      show({ message: tr("Could not restore that posting. Try again."), kind: "bad" }),
    onSettled: () => invalidateAfterDecision(queryClient),
  });
}

export function useRestoreAll() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const locale = useLocaleStore((state) => state.locale);
  const tr = (key: string, vars?: Record<string, string | number>) =>
    translate(locale, key, vars);

  return useMutation({
    mutationFn: (_count: number) => api.undoAll(),
    onSuccess: (_result, count) =>
      show({
        message: tr(count === 1 ? "Restored {count} posting." : "Restored {count} postings.", {
          count,
        }),
      }),
    onError: () =>
      show({ message: tr("Could not restore the hidden jobs. Try again."), kind: "bad" }),
    onSettled: () => invalidateAfterDecision(queryClient),
  });
}

export function useChangeStage() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const locale = useLocaleStore((state) => state.locale);
  const tr = (key: string, vars?: Record<string, string | number>) =>
    translate(locale, key, vars);

  return useMutation({
    mutationFn: ({ jobId, label }: { jobId: string; label: Stage }) =>
      api.feedback(jobId, label),
    onError: () =>
      show({ message: tr("Could not change that stage. Try again."), kind: "bad" }),
    onSettled: () => invalidateAfterDecision(queryClient),
  });
}
