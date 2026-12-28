export type WorkerControlMessage =
  | { type: "cancel-run"; id: number }
  | { type: "cancel-upload"; id: number };

export interface WorkerControlTargets {
  activeRunId: number | null;
  cancelRun: () => void;
  abortUpload: (id: number) => void;
}

/**
 * Control messages are scoped: an old stream closing or a CV upload timing
 * out must never cancel a different run that is currently active.
 */
export function applyWorkerControl(
  message: WorkerControlMessage,
  targets: WorkerControlTargets,
): void {
  if (message.type === "cancel-run") {
    if (targets.activeRunId === message.id) targets.cancelRun();
    return;
  }
  targets.abortUpload(message.id);
}
