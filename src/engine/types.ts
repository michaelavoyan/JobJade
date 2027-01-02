export type {
  Comp,
  Job,
  Lang,
  Period,
  ScoredJob,
  Stage,
} from "../shared/api.ts";
export { isStage, STAGES } from "../shared/api.ts";
export { SEGMENT_IDS } from "../shared/segments.ts";

/** A hidden decision with the job fields needed for free-text relatedness. */
export interface DecisionSearchSource {
  jobId: string;
  label: string;
  company: string;
  title: string;
  at: string;
  note?: string;
  locations: string[];
  description: string;
}

export interface Score {
  jobId: string;
  track: string;
  score: number;
  reasons: string[];
  flags: string[];
}

export interface SourceError {
  source: string;
  message: string;
}

/** Collection policy defaults: fresh boards are skipped for 30 min; failures wait 1 h. */
export const DEFAULT_COLLECTION_STALE_MS = 30 * 60_000;
export const DEFAULT_COLLECTION_RETRY_MS = 60 * 60_000;
