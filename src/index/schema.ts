/**
 * The shared company index: a public, signed list of boards.
 *
 * It is built centrally and verified by the browser before import, so a client
 * never repeats a 15-minute sweep and no browser can write it.
 */
import { SEGMENT_IDS, normalizeSegmentIds } from "../shared/segments.ts";

export const INDEX_VERSION = 2;
export const MAX_BOARDS = 20_000;
export const ATS_NAMES = [
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workable",
  "hibob",
  "comeet",
  "workday",
] as const;
/** The browser ignores an older signed snapshot and falls back to a local scan. */
export const MAX_INDEX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface IndexBoard {
  ats: string;
  ident: string;
  name: string;
  /** Stable company key shared by boards of the same employer. */
  companyId?: string;
  /** Public tenant token for boards that need one (Comeet). */
  token?: string;
  /** Employer segments from the shared taxonomy. */
  segments?: string[];
  roles?: number;
}

export interface CompanyIndex {
  version: number;
  builtAt: string;
  market: string;
  boards: IndexBoard[];
}

/**
 * Pick the bounded serving set from the durable catalog. Boards with more open
 * roles come first so the signed snapshot stays useful within MAX_BOARDS while
 * the catalog keeps every discovered board.
 */
export function selectServingBoards(
  boards: readonly IndexBoard[],
  limit = MAX_BOARDS,
): IndexBoard[] {
  if (boards.length <= limit) return [...boards];
  return [...boards]
    .sort(
      (a, b) =>
        (b.roles ?? 0) - (a.roles ?? 0) ||
        a.ats.localeCompare(b.ats) ||
        a.ident.localeCompare(b.ident),
    )
    .slice(0, Math.max(0, limit));
}

/** Throws on anything that is not a well-formed index. */
export function parseIndex(value: unknown): CompanyIndex {
  if (!value || typeof value !== "object") throw new Error("index must be an object");
  const raw = value as Record<string, unknown>;
  if (raw.version !== INDEX_VERSION) throw new Error("unsupported index version");
  const builtAt = typeof raw.builtAt === "string" ? raw.builtAt : "";
  if (!builtAt || Number.isNaN(Date.parse(builtAt))) throw new Error("index has no build date");
  const market = typeof raw.market === "string" ? raw.market.slice(0, 8) : "";
  if (!market) throw new Error("index has no market");
  if (!Array.isArray(raw.boards)) throw new Error("index has no boards");
  if (!raw.boards.length) throw new Error("index has no boards");
  if (raw.boards.length > MAX_BOARDS) throw new Error("index is too large");

  const boards: IndexBoard[] = [];
  const seen = new Set<string>();
  for (const entry of raw.boards) {
    if (!entry || typeof entry !== "object") throw new Error("index board is not an object");
    const board = entry as Record<string, unknown>;
    const ats = typeof board.ats === "string" ? board.ats : "";
    const ident = typeof board.ident === "string" ? board.ident.slice(0, 300) : "";
    const name = typeof board.name === "string" ? board.name.slice(0, 200) : "";
    if (!(ATS_NAMES as readonly string[]).includes(ats)) {
      throw new Error(`index names an unknown platform "${ats}"`);
    }
    if (!ident || !name) throw new Error("index board is missing ident or name");
    const key = `${ats}:${ident}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const roles = Number(board.roles);
    const companyId = typeof board.companyId === "string" ? board.companyId.trim().slice(0, 100) : "";
    const token = typeof board.token === "string" ? board.token.trim().slice(0, 200) : "";
    let segments: string[] | undefined;
    if (board.segments !== undefined) {
      if (!Array.isArray(board.segments)) throw new Error("index board segments must be an array");
      for (const value of board.segments) {
        if (typeof value !== "string" || !SEGMENT_IDS.includes(value.trim().toLowerCase())) {
          throw new Error(`index names an unknown segment "${String(value)}"`);
        }
      }
      const normalized = normalizeSegmentIds(board.segments, 3).sort();
      if (normalized.length) segments = normalized;
    }
    boards.push({
      ats,
      ident,
      name,
      ...(companyId ? { companyId } : {}),
      ...(token ? { token } : {}),
      ...(segments ? { segments } : {}),
      ...(Number.isFinite(roles) && roles > 0 ? { roles: Math.round(roles) } : {}),
    });
  }
  return { version: INDEX_VERSION, builtAt, market, boards };
}

/** The bytes that are signed: a fixed key order, no whitespace. */
export function canonicalIndex(index: CompanyIndex): string {
  const boards = index.boards
    .map((board) => {
      const segments = [...new Set(board.segments ?? [])].sort();
      return {
        ats: board.ats,
        ident: board.ident,
        name: board.name,
        ...(board.companyId ? { companyId: board.companyId } : {}),
        ...(board.token ? { token: board.token } : {}),
        ...(segments.length ? { segments } : {}),
        ...(board.roles ? { roles: board.roles } : {}),
      };
    })
    .sort((a, b) => `${a.ats}:${a.ident}`.localeCompare(`${b.ats}:${b.ident}`));
  return JSON.stringify({
    version: index.version,
    builtAt: index.builtAt,
    market: index.market,
    boards,
  });
}
