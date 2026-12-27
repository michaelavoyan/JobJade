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
