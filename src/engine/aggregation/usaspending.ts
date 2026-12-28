/**
 * Free US company seed from USAspending.gov.
 *
 * The awards API is public, keyless and public-domain. Recipients are grouped
 * by NAICS sector queries mapped to the shared segment taxonomy; the weekly
 * sweep fetches one bounded page per segment, probes the names against ATS
 * boards and stores hits with their segment labels already attached.
 */
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";
import { anySignal, getRunSignal } from "../util.ts";
import { PROVIDER_URLS } from "../../shared/provider-directory.ts";
import type { BoardHit } from "../discover-list.ts";
import { discoverFromList } from "../discover-list.ts";
import type { SweepProvider } from "./sweep-provider.ts";
import {
  addCompanySegments,
  companyIdFor,
  getSweepState,
  recordCatalogBoards,
  recordDiscoverySource,
  setSweepState,
  type CatalogDb,
} from "./catalog.ts";

const ENDPOINT =
  `${PROVIDER_URLS.usaspendingApi}/api/v2/search/spending_by_category/recipient/`;
const AGENT = "JobJade/0.1 (+https://github.com/michaelavoyan/JobJade)";
const CONTRACT_AWARD_TYPES = ["A", "B", "C", "D"];

export const USASPENDING_LICENSE = "U.S. federal government public data (public domain)";
export const USASPENDING_ATTRIBUTION =
  "Contains data from USAspending.gov, U.S. Department of the Treasury.";

/** Segment id -> NAICS codes accepted by the USAspending recipient search. */
export const USASPENDING_SEGMENT_NAICS: Record<string, string[]> = {
  tech: ["5415", "5112", "5182"],
  food: ["722310", "722320", "722330", "722410", "722511", "722513", "722514", "722515"],
  hospitality: [
    "721110",
    "721120",
    "721191",
    "721199",
    "721211",
    "721214",
    "721310",
    "561510",
    "561520",
    "561591",
  ],
  healthcare: ["62"],
  finance: ["52"],
  retail: ["42", "44", "45"],
  manufacturing: ["31", "32", "33"],
  construction: ["23", "53"],
  education: ["61"],
  public: ["92"],
  logistics: ["48", "49"],
  media: ["51"],
  energy: ["21", "22"],
  services: ["54", "55", "56", "81"],
  agriculture: ["11"],
  nonprofit: ["8131", "8132", "8133", "8134", "8139"],
};

export interface UsaSpendingRecipient {
  name: string;
  uei?: string;
  recipientId?: string;
  amount?: number;
}

export interface UsaSpendingPage {
  recipients: UsaSpendingRecipient[];
  page: number;
  hasNext: boolean;
}

const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

function cleanName(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
}

export async function usaspendingRecipients(
  segment: string,
  options: { page?: number; limit?: number; fetchFn?: typeof fetch } = {},
): Promise<UsaSpendingPage> {
  const naics = USASPENDING_SEGMENT_NAICS[segment];
  if (!naics) throw new Error(`unknown USAspending segment "${segment}"`);
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 100)));
  const fetchFn = options.fetchFn ?? fetch;

  const body = JSON.stringify({
    category: "recipient",
    filters: {
      award_type_codes: CONTRACT_AWARD_TYPES,
      naics_codes: naics,
    },
    page,
    limit,
    subawards: false,
  });

  const data = await scheduler.run("usaspending", async () => {
    const res = await fetchFn(ENDPOINT, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": AGENT,
      },
      body,
      signal: anySignal(AbortSignal.timeout(30_000), getRunSignal()),
    });
    if (!res.ok) {
      throw new HttpError(
        res.status,
        `USAspending HTTP ${res.status}`,
        retryAfterMs(res.headers.get("retry-after")),
      );
    }
    return (await res.json()) as {
      results?: unknown;
      page_metadata?: { hasNext?: unknown };
    };
  }, getRunSignal());

  if (!Array.isArray(data.results)) {
    throw new Error("USAspending response format changed: results is not an array");
  }

  const seen = new Set<string>();
  const recipients: UsaSpendingRecipient[] = [];
  for (const raw of data.results) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const recipientId =
      typeof record.recipient_id === "string" && record.recipient_id.trim()
        ? record.recipient_id.trim()
        : "";
    if (!recipientId) continue;
    const name = cleanName(record.name);
    const key = keyOf(name);
    if (key.length < 3 || seen.has(key) || /^miscellaneous\b/i.test(name)) continue;
    seen.add(key);
    const amount = Number(record.amount);
    recipients.push({
      name,
      ...(typeof record.uei === "string" && record.uei.trim() ? { uei: record.uei.trim() } : {}),
      recipientId,
      ...(Number.isFinite(amount) ? { amount } : {}),
    });
  }
  return { recipients, page, hasNext: data.page_metadata?.hasNext === true };
}

export interface UsaSweepInput {
  db: CatalogDb;
  skip?: ReadonlySet<string>;
  segments?: readonly string[];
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
  fetchRecipients?: typeof usaspendingRecipients;
  now?: () => string;
}

export interface UsaSweepResult {
  segments: number;
  fetched: number;
  names: number;
  probed: number;
  hits: number;
  errors: { name: string; message: string }[];
  next: Record<string, number>;
}

export async function sweepUsaSpending(input: UsaSweepInput): Promise<UsaSweepResult> {
  const { db } = input;
  const at = (input.now ?? (() => new Date().toISOString()))();
  const segments = input.segments ?? Object.keys(USASPENDING_SEGMENT_NAICS);
  const fetchRecipients = input.fetchRecipients ?? usaspendingRecipients;
  const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 100)));
  let fetched = 0;
  let probed = 0;
  let hitsCount = 0;
  const namesCount = { value: 0 };
  const errors: { name: string; message: string }[] = [];
  const next: Record<string, number> = {};

  recordDiscoverySource(db, {
    id: "US:usaspending",
    country: "US",
    url: `${PROVIDER_URLS.usaspendingWeb}/`,
    license: USASPENDING_LICENSE,
    attribution: USASPENDING_ATTRIBUTION,
    lastModified: null,
    updatedAt: at,
  });

  for (const segment of segments) {
    const stateKey = `usaspending:${segment}`;
    const pageState = getSweepState(db, "US", stateKey);
    const page = pageState && pageState.cursor > 0 ? pageState.cursor : 1;
    const result = await fetchRecipients(segment, { page, limit });
    fetched += result.recipients.length;

    const seen = new Set<string>();
    const names: string[] = [];
    for (const recipient of result.recipients) {
      const key = keyOf(recipient.name);
      if (key.length < 3 || input.skip?.has(key) || seen.has(key)) continue;
      seen.add(key);
      names.push(recipient.name);
    }
    namesCount.value += names.length;

    if (names.length) {
      try {
        const found = await input.discover({ names, limit: names.length });
        probed += found.probed;
        const hits = found.hits;
        hitsCount += hits.length;
        if (hits.length) {
          recordCatalogBoards(
            db,
            "US",
            hits.map((hit) => ({
              ats: hit.source,
              ident: hit.ident,
              name: hit.name,
              openRoles: hit.openRoles,
            })),
            at,
          );
          for (const hit of hits) {
            addCompanySegments(
              db,
              companyIdFor("US", hit.name),
              [segment],
              "usaspending",
              at,
            );
          }
        }
      } catch (error) {
        errors.push({ name: segment, message: (error as Error).message });
        continue;
      }
    }

    const nextPage = result.hasNext ? page + 1 : 1;
    next[segment] = nextPage;
    setSweepState(db, "US", stateKey, nextPage, at);
  }

  return {
    segments: segments.length,
    fetched,
    names: namesCount.value,
    probed,
    hits: hitsCount,
    errors,
    next,
  };
}


export function usaspendingProvider(
  sweepFn: typeof sweepUsaSpending = sweepUsaSpending,
): SweepProvider {
  return {
    summaryKey: "usSweep",
    label: "US free seeds",
    run: async ({ catalog, skip, now }) => {
      const result = await sweepFn({
        db: catalog,
        skip,
        discover: async (request) =>
          discoverFromList({ names: request.names, limit: request.limit }),
        now: () => now().toISOString(),
      });
      return {
        summary: {
          segments: result.segments,
          fetched: result.fetched,
          names: result.names,
          probed: result.probed,
          hits: result.hits,
          errors: result.errors.length,
        },
        message: `US free seeds: ${result.segments} segment(s) · ${result.names} name(s) checked · ${result.hits} hit(s)`,
      };
    },
  };
}
