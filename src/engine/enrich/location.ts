import {
  HYBRID_LOCALE_TERMS,
  REMOTE_LOCALE_TERMS,
  includesLocaleTerm,
  matchAliases,
} from "../location-match.ts";

export interface CanonLocation {
  cities: string[];
  remote: boolean;
  hybrid: boolean;
}

/**
 * Maps free-text locations onto canonical names. Postings mix languages and
 * spell the same city several ways ("תל אביב-יפו", "Tel Aviv District"), so this
 * is alias-driven rather than a fixed list.
 */
export function canonicalLocation(
  raw: string[],
  aliases: Record<string, string>,
): CanonLocation {
  const cities = new Set<string>();
  let remote = false;
  let hybrid = false;

  for (const item of raw) {
    if (!item) continue;
    const text = item.trim();
    if (!text) continue;

    const isRemote = includesLocaleTerm(text, REMOTE_LOCALE_TERMS);
    const isHybrid = includesLocaleTerm(text, HYBRID_LOCALE_TERMS);
    if (isRemote) remote = true;
    if (isHybrid) hybrid = true;

    let matched = false;
    for (const [, canonical] of matchAliases(text, aliases)) {
      if (canonical === "Remote") remote = true;
      else if (canonical === "Hybrid") hybrid = true;
      else cities.add(canonical);
      matched = true;
    }
    if (!matched && !isRemote && !isHybrid) cities.add(titleCaseCity(text));
  }

  return { cities: [...cities], remote, hybrid };
}

function titleCaseCity(s: string): string {
  return s
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}


