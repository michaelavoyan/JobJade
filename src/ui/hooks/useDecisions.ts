import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Stage } from "../../shared/api.ts";
import { api } from "../api/client.ts";
import { invalidateAfterDecision, keys } from "../state/queries.ts";
import { useToastStore } from "../state/toast.ts";
import { useI18n } from "../i18n/index.ts";

/** Every posting the user has labelled, or a free-text search of them. */
export function useDecisions(query = "") {
  const q = query.trim();
  return useQuery({
    queryKey: q ? keys.decisionSearch(q) : keys.decisions,
    queryFn: ({ signal }) => api.getDecisions(q || undefined, signal),
    placeholderData: (previous) => previous,
  });
}

export function useRestoreDecision() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const { t } = useI18n();

  return useMutation({
    mutationFn: (jobId: string) => api.undo(jobId),
    onError: () =>
      show({ message: t("Could not restore that posting. Try again."), kind: "bad" }),
    onSettled: () => invalidateAfterDecision(queryClient),
  });
}

export function useRestoreAll() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const { t } = useI18n();

  return useMutation({
    mutationFn: (_count: number) => api.undoAll(),
    onSuccess: (_result, count) =>
      show({
        message: t(count === 1 ? "Restored {count} posting." : "Restored {count} postings.", {
          count,
        }),
      }),
    onError: () =>
      show({ message: t("Could not restore the hidden jobs. Try again."), kind: "bad" }),
    onSettled: () => invalidateAfterDecision(queryClient),
  });
}

export function useChangeStage() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const { t } = useI18n();

  return useMutation({
    mutationFn: ({ jobId, label }: { jobId: string; label: Stage }) =>
      api.feedback(jobId, label),
    onError: () =>
      show({ message: t("Could not change that stage. Try again."), kind: "bad" }),
    onSettled: () => invalidateAfterDecision(queryClient),
  });
}
