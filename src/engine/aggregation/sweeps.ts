import type { CatalogDb } from "./catalog.ts";
import type { BackfillJob, SweepProvider } from "./sweep-provider.ts";
import { israelRegistryProvider, type sweepIsraelRegistry } from "./sweep.ts";
import { usaspendingProvider, type sweepUsaSpending } from "./usaspending.ts";
import { usRegistriesProvider, type sweepUsRegistries } from "./us-registry.ts";

export interface SweepAdapters {
  israelRegistry?: typeof sweepIsraelRegistry;
  usAspending?: typeof sweepUsaSpending;
  usRegistries?: typeof sweepUsRegistries;
}

/** Compose the built-in sweep providers; tests/callers may inject adapters. */
export function aggregationSweeps(
  adapters: SweepAdapters = {},
): Record<string, SweepProvider> {
  return {
    israel_registry: israelRegistryProvider(adapters.israelRegistry),
    usaspending: usaspendingProvider(adapters.usAspending),
    us_registries: usRegistriesProvider(adapters.usRegistries),
  };
}

export const AGGREGATION_SWEEPS: Readonly<Record<string, SweepProvider>> =
  aggregationSweeps();

export function backfillJob(
  id: string,
  registry: Readonly<Record<string, SweepProvider>> = AGGREGATION_SWEEPS,
): BackfillJob {
  const job = Object.values(registry).find((entry) => entry.backfill?.id === id)?.backfill;
  if (!job) throw new Error(`no registered backfill provider "${id}"`);
  if (!job.completionMetaKey) {
    throw new Error(`backfill provider "${id}" is missing completionMetaKey`);
  }
  return job;
}

export type { BackfillJob, SweepProvider, SweepContext, SweepOutput } from "./sweep-provider.ts";
