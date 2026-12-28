import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { keys } from "../state/queries.ts";
import { useToastStore } from "../state/toast.ts";
import { useLocaleStore, translate } from "../i18n/index.ts";

export function useLearning() {
  return useQuery({
    queryKey: keys.learning,
    queryFn: api.getLearning,
  });
}

export function useConstraint() {
  const queryClient = useQueryClient();
  const show = useToastStore((state) => state.show);
  const locale = useLocaleStore((state) => state.locale);
  const tr = (key: string, vars?: Record<string, string | number>) =>
    translate(locale, key, vars);

  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: "confirmed" | "rejected" }) =>
      api.setConstraint(id, status),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.learning }),
    onError: () =>
      show({ message: tr("Could not save that change. Try again."), kind: "bad" }),
  });
}
