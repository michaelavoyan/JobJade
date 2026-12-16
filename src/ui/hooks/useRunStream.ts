import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRunStore } from "../state/run.ts";
import { cancelRun, setRunClient, startRun } from "../run/session.ts";

/**
 * Starts a run and follows it to the end.
 *
 * The stream itself belongs to the page (`run/session.ts`), not to this hook:
 * a component that starts a run and then unmounts must not kill it.
 */
export function useRunStream() {
  const queryClient = useQueryClient();
  const status = useRunStore((state) => state.status);

  useEffect(() => setRunClient(queryClient), [queryClient]);

  const cancel = useCallback(() => cancelRun(), []);

  return { run: startRun, status, cancel };
}
