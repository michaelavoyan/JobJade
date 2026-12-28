/**
 * Bounded weekly sweep of the Israeli Corporations Authority registry.
 *
 * One CKAN window per run: the cursor lives in the aggregation catalog and
 * wraps at the end of the active register, so the whole registry is covered
 * over several weeks without downloading all 400k rows every time.
 */
import type { Db } from "../../storage/db.ts";
import { discoverFromList } from "../discover-list.ts";
import type { SweepProvider } from "./sweep-provider.ts";
import type { BoardHit } from "../discover-list.ts";
import {
  ISRAEL_REGISTRY,
  israelRegistryCompanies,
  israelRegistryMeta,
  type RegistryMeta,
  type RegistryWindow,
} from "../company-list.ts";
import {
  getSweepState,
  recordCatalogBoards,
  recordDiscoverySource,
  setSweepState,
} from "./catalog.ts";

const SOURCE = "ica_companies";
const DEFAULT_LIMIT = 32_000;

export interface SweepInput {
  db: Db;
  skip?: ReadonlySet<string>;
  limit?: number;
  discover: (options: {
    names: string[];
    limit: number;
  }) => Promise<{
    names: number;
    probed: number;
    hits: BoardHit[];
    checked: string[];
    errors: { name: string; message: string }[];
  }>;
  fetchWindow?: (options: { offset: number; limit: number }) => Promise<RegistryWindow>;
  fetchMeta?: () => Promise<RegistryMeta>;
  now?: () => string;
}

export interface SweepResult {
  total: number;
  offset: number;
  names: number;
  probed: number;
  hits: BoardHit[];
  errors: { name: string; message: string }[];
  nextCursor: number;
  cycleComplete: boolean;
  updatedAt?: string;
}

const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export async function sweepIsraelRegistry(input: SweepInput): Promise<SweepResult> {
  const { db } = input;
  const limit = Math.min(DEFAULT_LIMIT, Math.max(1, Math.floor(input.limit ?? DEFAULT_LIMIT)));
  const now = input.now ?? (() => new Date().toISOString());
  const fetchWindow =
    input.fetchWindow ?? ((options) => israelRegistryCompanies(fetch, options));
  const fetchMeta = input.fetchMeta ?? (() => israelRegistryMeta());
  const at = now();

  let state = getSweepState(db, "IL", SOURCE);
  let offset = state?.cursor ?? 0;
  let window = await fetchWindow({ offset, limit });
  if (window.total > 0 && offset >= window.total && offset !== 0) {
    offset = 0;
    window = await fetchWindow({ offset, limit });
  }

  const seen = new Set<string>();
  const names: string[] = [];
  for (const company of window.companies) {
    const key = keyOf(company.name);
    if (key.length < 3 || input.skip?.has(key) || seen.has(key)) continue;
    seen.add(key);
    names.push(company.name);
  }

  let found: { names: number; probed: number; hits: BoardHit[]; checked: string[]; errors: { name: string; message: string }[] };
  if (names.length) {
    found = await input.discover({ names, limit: names.length });
  } else {
    found = { names: 0, probed: 0, hits: [], checked: [], errors: [] };
  }
  if (found.hits.length) {
    recordCatalogBoards(
      db,
      "IL",
      found.hits.map((hit) => ({
        ats: hit.source,
        ident: hit.ident,
        name: hit.name,
        openRoles: hit.openRoles,
      })),
      at,
    );
  }

  let meta: RegistryMeta | null = null;
  try {
    meta = await fetchMeta();
  } catch {
    // Source metadata is provenance; a metadata outage must not lose the sweep.
  }
  recordDiscoverySource(db, {
    id: `IL:${SOURCE}`,
    country: "IL",
    url: ISRAEL_REGISTRY.url,
    license: meta?.license ?? ISRAEL_REGISTRY.license,
    attribution: ISRAEL_REGISTRY.attribution,
    lastModified: meta?.lastModified ?? null,
    updatedAt: at,
  });

  const cycleComplete = window.total > 0 && window.nextOffset >= window.total;
  const nextCursor = cycleComplete ? 0 : window.nextOffset;
  setSweepState(db, "IL", SOURCE, nextCursor, at);
  return {
    total: window.total,
    offset,
    names: names.length,
    probed: found.probed,
    hits: found.hits,
    errors: found.errors,
    nextCursor,
    cycleComplete,
    ...(meta?.lastModified ? { updatedAt: meta.lastModified } : {}),
  };
}


export function israelRegistryProvider(
  sweepFn: typeof sweepIsraelRegistry = sweepIsraelRegistry,
): SweepProvider {
  return {
    summaryKey: "sweep",
    label: "IL registry",
    backfill: {
      id: "ica",
      market: { code: "IL", file: "market.il.yaml" },
      completionMetaKey: "ica_backfill_completed_at",
      envWindow: "ICA_BACKFILL_WINDOW",
      defaultWindow: 16_000,
      targetPath: "dist/index-il.json",
      readCursor: (catalog) => getSweepState(catalog, "IL", SOURCE)?.cursor ?? 0,
    },
    run: async ({ catalog, skip, now, windowRows }) => {
      const result = await sweepFn({
        db: catalog,
        skip,
        ...(windowRows ? { limit: windowRows } : {}),
        discover: async (request) =>
          discoverFromList({ names: request.names, limit: request.limit }),
        now: () => now().toISOString(),
      });
      return {
        summary: {
          total: result.total,
          offset: result.offset,
          names: result.names,
          probed: result.probed,
          hits: result.hits.length,
          errors: result.errors.length,
          nextCursor: result.nextCursor,
        },
        message: `IL registry: ${result.names} name(s) checked · ${result.hits.length} hit(s) · next cursor ${result.nextCursor}`,
        complete: result.cycleComplete,
      };
    },
  };
}
