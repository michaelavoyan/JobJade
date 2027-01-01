import { useIsMutating } from "@tanstack/react-query";
import { useRunStore } from "../state/run.ts";
import { profileWriteKey, type ProfileWriteScope } from "../state/queries.ts";

/**
 * A run and a profile write are exclusive: the engine rewrites the profile and
 * the plan, and a run scores against them. Every input that feeds either one
 * disables itself from this single answer, instead of each rejecting an edit
 * after the fact. A scoped save passes its own scope to stay live while it
 * serializes and coalesces its own writes.
 */
export function useBusy(except?: ProfileWriteScope): boolean {
  const running = useRunStore((state) => state.status === "running");
  const writing =
    useIsMutating({
      mutationKey: profileWriteKey(),
      ...(except
        ? {
            predicate: (mutation) => {
              const key = mutation.options.mutationKey;
              return !(key?.[0] === "profile" && key[1] === except);
            },
          }
        : {}),
    }) > 0;
  return running || writing;
}
