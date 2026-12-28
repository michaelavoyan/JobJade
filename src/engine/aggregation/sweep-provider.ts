import type { CatalogDb } from "./catalog.ts";

export interface SweepContext {
  catalog: CatalogDb;
  skip: Set<string>;
  now: () => Date;
  /** Provider window size for bounded backfill runs. */
  windowRows?: number;
}

export interface SweepOutput {
  summary: Record<string, unknown>;
  message: string;
  complete?: boolean;
}

export interface BackfillJob {
  id: string;
  market: { code: string; file: string };
  completionMetaKey: string;
  envWindow: string;
  defaultWindow: number;
  targetPath: string;
  readCursor: (catalog: CatalogDb) => string | number;
}

export interface SweepProvider {
  summaryKey: string;
  label: string;
  /** Present when this provider supports bounded backfill windows. */
  backfill?: BackfillJob;
  run: (context: SweepContext) => Promise<SweepOutput>;
}
