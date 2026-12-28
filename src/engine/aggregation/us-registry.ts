/**
 * Free US company seeds from state corporate registries on Socrata.
 *
 * The backfill walks active corporation datasets with keyset cursors so each
 * run reads one bounded page, probes the names against public ATS boards and
 * stores verified hits in the shared US catalog. Datasets are ordered by their
 * registry id, which keeps pagination stable while the state updates monthly.
 */
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";
import { anySignal, getRunSignal } from "../util.ts";
import { PROVIDER_URLS } from "../../shared/provider-directory.ts";
import type { BoardHit } from "../discover-list.ts";
import { discoverFromList } from "../discover-list.ts";
import type { SweepProvider } from "./sweep-provider.ts";
import {
  getTextSweepState,
  recordCatalogBoards,
  recordDiscoverySource,
  setTextSweepState,
  type CatalogDb,
} from "./catalog.ts";

const AGENT = "JobJade/0.1 (+https://github.com/michaelavoyan/JobJade)";
const DONE = "done";
export const US_REGISTRY_DONE = DONE;
export const DEFAULT_US_REGISTRY_LIMIT = 16_000;

export interface UsRegistrySource {
  key: string;
  state: "NY" | "TX";
  label: string;
  endpoint: string;
  webUrl: string;
  idField: string;
  nameField: string;
  license: string;
  attribution: string;
}

export const US_REGISTRY_SOURCES: readonly UsRegistrySource[] = [
  {
    key: "ny_corporations",
    state: "NY",
    label: "New York active corporations",
    endpoint: `${PROVIDER_URLS.nyRegistry}/resource/n9v6-gdp6.json`,
    webUrl: `${PROVIDER_URLS.nyRegistry}/Economic-Development/Active-Corporations-Beginning-1800/n9v6-gdp6`,
    idField: "dos_id",
    nameField: "current_entity_name",
    license: "New York State open data (data.ny.gov OPEN-NY Terms of Use)",
    attribution: "New York State Department of State",
  },
  {
    key: "tx_franchise",
    state: "TX",
    label: "Texas active franchise taxpayers",
    endpoint: `${PROVIDER_URLS.txRegistry}/resource/9cir-efmm.json`,
    webUrl: `${PROVIDER_URLS.txRegistry}/dataset/Active-Franchise-Taxpayers/9cir-efmm`,
    idField: "taxpayer_number",
    nameField: "taxpayer_name",
    license: "Public Domain",
    attribution: "Texas Comptroller of Public Accounts",
  },
];

const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

function cleanName(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
}

export function usRegistrySource(key: string): UsRegistrySource {
  const source = US_REGISTRY_SOURCES.find((entry) => entry.key === key);
  if (!source) throw new Error(`unknown US registry source "${key}"`);
  return source;
}

export interface UsRegistryRow {
  id: string;
  name: string;
}

export interface UsRegistryWindow {
  source: string;
  rows: UsRegistryRow[];
  /** True when this page is shorter than the requested limit (end of dataset). */
  done: boolean;
}

export interface UsRegistryWindowOptions {
  /** Return rows whose id is strictly greater than this cursor. */
  after?: string;
  limit?: number;
  fetchFn?: typeof fetch;
}

/**
 * One keyset page from a Socrata active-company dataset. The query uses the
 * documented SODA parameters (`$select`, `$where`, `$order`, `$limit`) and a
 * descriptive agent; no API key is required for moderate pagination.
 */
export async function usRegistryWindow(
  sourceKey: string,
  options: UsRegistryWindowOptions = {},
): Promise<UsRegistryWindow> {
  const source = usRegistrySource(sourceKey);
  const limit = Math.min(
    32_000,
    Math.max(1, Math.floor(options.limit ?? DEFAULT_US_REGISTRY_LIMIT)),
  );
  const fetchFn = options.fetchFn ?? fetch;
  const params = new URLSearchParams({
    $select: `${source.idField},${source.nameField}`,
    $order: `${source.idField} ASC`,
    $limit: String(limit),
  });
  if (options.after) {
    const escaped = options.after.replace(/'/g, "''");
    params.set("$where", `${source.idField} > '${escaped}'`);
  }
  const url = `${source.endpoint}?${params.toString()}`;

  const raw = await scheduler.run("socrata", async () => {
    const res = await fetchFn(url, {
      headers: { accept: "application/json", "user-agent": AGENT },
      signal: anySignal(AbortSignal.timeout(60_000), getRunSignal()),
    });
    if (!res.ok) {
      throw new HttpError(
        res.status,
        `Socrata HTTP ${res.status}`,
        retryAfterMs(res.headers.get("retry-after")),
      );
    }
    return (await res.json()) as unknown;
  }, getRunSignal());

  if (!Array.isArray(raw)) {
    throw new Error("Socrata response format changed: expected an array of rows");
  }
  const rows: UsRegistryRow[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const rawId = record[source.idField];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) continue;
    rows.push({ id, name: cleanName(record[source.nameField]) });
  }
  return { source: source.key, rows, done: rows.length < limit };
}

export interface UsRegistrySweepInput {
  db: CatalogDb;
  skip?: ReadonlySet<string>;
  limit?: number;
  sources?: readonly string[];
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
  fetchWindow?: typeof usRegistryWindow;
  now?: () => string;
}

export interface UsRegistrySweepResult {
  source: string | null;
  fetched: number;
  names: number;
  probed: number;
  hits: number;
  errors: { name: string; message: string }[];
  /** All configured sources reached the end of their dataset. */
  cycleComplete: boolean;
  cursor: string;
}

function progressSignature(db: CatalogDb, sources: readonly UsRegistrySource[]): string {
  return sources
    .map((source) => `${source.key}=${getTextSweepState(db, "US", source.key)?.cursor ?? ""}`)
    .join(",");
}

/**
 * One bounded window across the state registries. Completed sources are
 * skipped; the first source without a done cursor is advanced. The cursor is
 * stored per source, and `cycleComplete` becomes true only after every source
 * has reached the end of its dataset.
 */
export async function sweepUsRegistries(
  input: UsRegistrySweepInput,
): Promise<UsRegistrySweepResult> {
  const { db } = input;
  const at = (input.now ?? (() => new Date().toISOString()))();
  const fetchWindow = input.fetchWindow ?? usRegistryWindow;
  const allowedKeys = input.sources
    ? new Set(input.sources)
    : new Set(US_REGISTRY_SOURCES.map((source) => source.key));
  const sources = US_REGISTRY_SOURCES.filter((source) => allowedKeys.has(source.key));
  if (!sources.length) throw new Error("no US registry sources configured");
  const limit = Math.min(
    32_000,
    Math.max(1, Math.floor(input.limit ?? DEFAULT_US_REGISTRY_LIMIT)),
  );
  const errors: { name: string; message: string }[] = [];

  for (const source of sources) {
    recordDiscoverySource(db, {
      id: `US:registry:${source.key}`,
      country: "US",
      url: source.webUrl,
      license: source.license,
      attribution: source.attribution,
      lastModified: null,
      updatedAt: at,
    });
  }

  const active = sources.find((source) => getTextSweepState(db, "US", source.key)?.cursor !== DONE);
  if (!active) {
    return {
      source: null,
      fetched: 0,
      names: 0,
      probed: 0,
      hits: 0,
      errors,
      cycleComplete: true,
      cursor: progressSignature(db, sources),
    };
  }

  const cursor = getTextSweepState(db, "US", active.key)?.cursor;
  const window = await fetchWindow(active.key, {
    limit,
    ...(cursor ? { after: cursor } : {}),
  });
  const seen = new Set<string>();
  const names: string[] = [];
  for (const row of window.rows) {
    const key = keyOf(row.name);
    if (key.length < 3 || input.skip?.has(key) || seen.has(key)) continue;
    seen.add(key);
    names.push(row.name);
  }

  let found: {
    names: number;
    probed: number;
    hits: BoardHit[];
    checked: string[];
    errors: { name: string; message: string }[];
  };
  if (names.length) {
    found = await input.discover({ names, limit: names.length });
  } else {
    found = { names: 0, probed: 0, hits: [], checked: [], errors: [] };
  }
  errors.push(...found.errors);
  if (found.hits.length) {
    recordCatalogBoards(
      db,
      "US",
      found.hits.map((hit) => ({
        ats: hit.source,
        ident: hit.ident,
        name: hit.name,
        openRoles: hit.openRoles,
      })),
      at,
    );
  }

  const lastId = window.rows.at(-1)?.id ?? cursor ?? "";
  if (window.done) {
    setTextSweepState(db, "US", active.key, DONE, at);
  } else if (lastId !== (cursor ?? "")) {
    setTextSweepState(db, "US", active.key, lastId, at);
  } else {
    throw new Error(`${active.label} returned a page that did not advance the cursor`);
  }

  const cycleComplete = sources.every(
    (source) => getTextSweepState(db, "US", source.key)?.cursor === DONE,
  );
  return {
    source: active.key,
    fetched: window.rows.length,
    names: names.length,
    probed: found.probed,
    hits: found.hits.length,
    errors,
    cycleComplete,
    cursor: progressSignature(db, sources),
  };
}

export function usRegistryProgress(
  db: CatalogDb,
  sources: readonly UsRegistrySource[] = US_REGISTRY_SOURCES,
): string {
  return progressSignature(db, sources);
}


export function usRegistriesProvider(
  sweepFn: typeof sweepUsRegistries = sweepUsRegistries,
): SweepProvider {
  return {
    summaryKey: "usRegistrySweep",
    label: "US registry",
    backfill: {
      id: "us",
      market: { code: "US", file: "market.us.yaml" },
      completionMetaKey: "us_backfill_completed_at",
      envWindow: "US_BACKFILL_WINDOW",
      defaultWindow: 16_000,
      targetPath: "dist/index-us.json",
      readCursor: (catalog) => usRegistryProgress(catalog),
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
          source: result.source,
          fetched: result.fetched,
          names: result.names,
          probed: result.probed,
          hits: result.hits,
          errors: result.errors.length,
          cycleComplete: result.cycleComplete,
          cursor: result.cursor,
        },
        message: `US registry${result.source ? ` (${result.source})` : ""}: ${result.names} name(s) checked · ${result.hits} hit(s)`,
        complete: result.cycleComplete,
      };
    },
  };
}
