/** Work-mode precedence shared by the page, delivery and scoring prompt. */
export type JobWorkMode = "remote" | "hybrid";

export function workMode(job: { remote: boolean; hybrid: boolean }): JobWorkMode | null {
  if (job.remote) return "remote";
  if (job.hybrid) return "hybrid";
  return null;
}

/** English display label for a work mode; UI dictionaries translate it. */
export function workModeLabel(job: { remote: boolean; hybrid: boolean }): "Remote" | "Hybrid" | null {
  const mode = workMode(job);
  if (mode === "remote") return "Remote";
  if (mode === "hybrid") return "Hybrid";
  return null;
}
