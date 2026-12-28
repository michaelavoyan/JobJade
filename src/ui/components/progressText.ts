import type { RunProgress } from "../../shared/api.ts";
import { tGlobal } from "../i18n/index.ts";

const n = (value: number) => value.toLocaleString();

/**
 * One plain sentence for a running job, built from the engine's structured
 * progress rather than from a log line. Each stage says what it is doing and
 * how far it has come.
 */
export function progressLine(progress: RunProgress | null): string | null {
  if (!progress) return null;
  if (progress.stage === "directory") {
    return tGlobal("Finding companies — {done} of {total} names checked, {found} with open roles", { done: n(progress.done), total: n(progress.total), found: n(progress.found ?? 0) });
  }
  if (progress.stage === "collect") {
    if (progress.unit === "companies") {
      return tGlobal("Reading job boards — {done} of {total} companies, {postings} postings so far", { done: n(progress.done), total: n(progress.total), postings: n(progress.postings ?? 0) });
    }
    return tGlobal("Reading job boards — {done} of {total} sources, {postings} postings so far", { done: n(progress.done), total: n(progress.total), postings: n(progress.postings ?? 0) });
  }
  return tGlobal("Scoring postings — {done} of {total} checked", { done: n(progress.done), total: n(progress.total) });
}

/** What the run is doing while a stage has no count yet. */
export function stageLine(stage: string | null): string | null {
  switch (stage) {
    case "plan":
      return tGlobal("Planning the search from your CV…");
    case "prepare":
      return tGlobal("Preparing scoring for the companies found…");
    case "directory":
    case "sweep":
    case "discovery":
      return tGlobal("Reading the public company directory…");
    case "existing":
    case "collect":
      return tGlobal("Reading the companies' job boards…");
    case "score":
      return tGlobal("Scoring postings against your CV…");
    case "digest":
      return tGlobal("Writing your digest…");
    default:
      return null;
  }
}
