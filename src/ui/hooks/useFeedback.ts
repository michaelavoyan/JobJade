import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  Decision,
  DecisionsResponse,
  JobsResponse,
  ScoredJob,
  Stage,
} from "../../shared/api.ts";
import { api } from "../api/client.ts";
import { invalidateAfterDecision, keys } from "../state/queries.ts";
import { useToastStore } from "../state/toast.ts";
import { useSupportStore } from "../state/support.ts";
import { useLocaleStore, translate } from "../i18n/index.ts";

export interface FeedbackInput {
  job: ScoredJob;
  label: Stage;
}

interface Snapshot {
  jobs: [readonly unknown[], JobsResponse | undefined][];
  decisions: DecisionsResponse | undefined;
}

/**
 * Records a decision.
 *
 * The card leaves the list before the server answers, because applying is the
 * one action where waiting feels broken; the snapshot is put back if the write
 * fails, and the toast always offers the way back.
 */
export function useFeedback() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const locale = useLocaleStore((state) => state.locale);
  const tr = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars);

  return useMutation({
    mutationFn: ({ job, label, note }: FeedbackInput & { note?: string }) =>
      api.feedback(job.id, label, note),

    onMutate: async ({ job, label }): Promise<Snapshot> => {
      await queryClient.cancelQueries({ queryKey: keys.jobsRoot });
      const snapshot: Snapshot = {
        jobs: queryClient.getQueriesData<JobsResponse>({ queryKey: keys.jobsRoot }),
        decisions: queryClient.getQueryData<DecisionsResponse>(keys.decisions),
      };

      queryClient.setQueriesData<JobsResponse>({ queryKey: keys.jobsRoot }, (old) =>
        old
          ? {
              ...old,
              jobs: old.jobs.filter((entry) => entry.id !== job.id),
              total: Math.max(0, old.total - 1),
            }
          : old,
      );

      const entry: Decision = {
        jobId: job.id,
        label,
        company: job.company,
        title: job.title,
        at: new Date().toISOString(),
      };
      queryClient.setQueryData<DecisionsResponse>(keys.decisions, (old) => ({
        decisions: [entry, ...(old?.decisions ?? []).filter((d) => d.jobId !== job.id)],
      }));

      return snapshot;
    },

    onError: (_error, _input, snapshot) => {
      for (const [key, data] of snapshot?.jobs ?? []) queryClient.setQueryData(key, data);
      queryClient.setQueryData(keys.decisions, snapshot?.decisions);
      show({
        message: tr("Could not save that decision. Check the server and try again."),
        kind: "bad",
      });
    },

    onSuccess: (_result, { job, label }) => {
      // Ask for support once, after a real outcome, never after a skip.
      if (label === "applied" || label === "interview") {
        useSupportStore.getState().maybePrompt();
      }
      // A decision hides the posting for good, so it must be reversible.
      show({
        message: tr("{label} · {company} — {title}", {
          label: label === "applied" ? tr("Applied") : tr("Skipped"),
          company: job.company,
          title: job.title,
        }),
        undo: () => {
          void (async () => {
            try {
              await api.undo(job.id);
            } catch {
              show({
                message: tr("Could not undo that. The decision is still saved."),
                kind: "bad",
              });
              return;
            }
            invalidateAfterDecision(queryClient);
          })();
        },
        // A skip is the moment the reason is known. A note only ever proposes a
        // rule; it changes nothing until the learning section confirms it.
        note:
          label === "skipped"
            ? {
                placeholder: tr("Why? e.g. too far — optional"),
                label: tr("Save note"),
                ariaLabel: tr("Why you skipped this job"),
                onSave: async (text) => {
                  try {
                    await api.feedback(job.id, label, text);
                  } catch {
                    show({ message: tr("Could not save that note. Try again."), kind: "bad" });
                    return;
                  }
                  void queryClient.invalidateQueries({ queryKey: keys.learning });
                },
              }
            : undefined,
      });
    },

    onSettled: () => invalidateAfterDecision(queryClient),
  });
}
