export type WorkerControlMessage =
  | { type: "cancel-run"; id: number }
  | { type: "cancel-upload"; id: number };

/**
 * Owns the worker's active-run and in-flight-upload state. Cancellation
 * messages are scoped so a closed old stream or a completed upload's timeout
 * can never cancel a different active run.
 */
export class WorkerControl {
  private activeRunId: number | null = null;
  private readonly uploads = new Map<number, AbortController>();

  /** Returns false when a run is already active; the duplicate must not own it. */
  beginRun(id: number): boolean {
    if (this.activeRunId !== null) return false;
    this.activeRunId = id;
    return true;
  }

  finishRun(id: number): void {
    if (this.activeRunId === id) this.activeRunId = null;
  }

  beginUpload(id: number): AbortController {
    const controller = new AbortController();
    this.uploads.set(id, controller);
    return controller;
  }

  finishUpload(id: number): void {
    this.uploads.delete(id);
  }

  handle(message: WorkerControlMessage, cancelRun: () => void): void {
    if (message.type === "cancel-run") {
      if (this.activeRunId === message.id) cancelRun();
      return;
    }
    this.uploads.get(message.id)?.abort();
  }
}
