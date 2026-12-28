/**
 * First-run market hints derived only from coarse browser/edge signals.
 * These choose a default template when no market config exists; they never
 * override an existing or user-chosen market.
 */

/** Time zones that unambiguously map to a currently shipped market template. */
const TIMEZONE_COUNTRIES: Record<string, string> = {
  "Asia/Jerusalem": "IL",
  "America/New_York": "US",
  "America/Detroit": "US",
  "America/Kentucky/Louisville": "US",
  "America/Kentucky/Monticello": "US",
  "America/Indiana/Indianapolis": "US",
  "America/Indiana/Vincennes": "US",
  "America/Indiana/Winamac": "US",
  "America/Indiana/Marengo": "US",
  "America/Indiana/Petersburg": "US",
  "America/Indiana/Vevay": "US",
  "America/Chicago": "US",
  "America/Indiana/Tell_City": "US",
  "America/Indiana/Knox": "US",
  "America/Menominee": "US",
  "America/North_Dakota/Center": "US",
  "America/North_Dakota/New_Salem": "US",
  "America/North_Dakota/Beulah": "US",
  "America/Denver": "US",
  "America/Boise": "US",
  "America/Phoenix": "US",
  "America/Los_Angeles": "US",
  "America/Anchorage": "US",
  "America/Juneau": "US",
  "America/Sitka": "US",
  "America/Metlakatla": "US",
  "America/Yakutat": "US",
  "America/Nome": "US",
  "America/Adak": "US",
  "Pacific/Honolulu": "US",
};

/** Region subtag of the first browser language that carries one (en-US, he-IL). */
export function countryFromLanguage(languages: readonly string[]): string | null {
  for (const tag of languages) {
    if (!tag) continue;
    let region: string | undefined;
    try {
      region = new Intl.Locale(tag).region;
    } catch {
      // Fall back to the simple language-REGION form below.
    }
    if (!region) {
      const match = /^[A-Za-z]{2,3}[-_][A-Za-z]{2}(?:$|[-_])/.exec(tag.trim());
      const candidate = match?.[0]?.replace(/_/g, "-").split("-")[1];
      if (candidate && /^[A-Za-z]{2}$/.test(candidate)) region = candidate;
    }
    if (region && /^[A-Za-z]{2}$/.test(region)) {
      const code = region.toUpperCase();
      if (code !== "ZZ") return code;
    }
  }
  return null;
}

export function countryFromTimezone(timeZone: string | undefined): string | null {
  if (!timeZone) return null;
  return TIMEZONE_COUNTRIES[timeZone] ?? null;
}

export type MarketLaunch = "public" | "debug";

export interface MarketOption {
  code: string;
  label: string;
  launched: boolean;
  debugOnly: boolean;
}

export interface MarketOptionSource {
  code: string;
  label?: string;
  launch?: MarketLaunch;
}

/** Derive display labels and launch gates from one manifest/config source. */
export function marketOptions(sources: readonly MarketOptionSource[]): MarketOption[] {
  return sources.map((source) => {
    const launch = source.launch ?? "debug";
    return {
      code: source.code.trim().toLowerCase(),
      label: source.label?.trim() || source.code.trim().toUpperCase(),
      launched: launch === "public",
      debugOnly: launch === "debug",
    };
  });
}

/** Pick the detected market only when its option and launch gate allow it. */
export function pickLaunchedMarket(
  country: string | null,
  options: readonly MarketOption[],
  fallback = "il",
): string {
  const launched = options.filter((option) => option.launched).map((option) => option.code);
  return pickAvailableMarket(country, launched, fallback);
}

/** Pick the detected market only when its template exists; otherwise fallback. */
export function pickAvailableMarket(
  country: string | null,
  available: readonly string[],
  fallback = "il",
): string {
  const codes = available.map((code) => code.trim().toLowerCase()).filter(Boolean);
  const detected = country?.trim().toLowerCase();
  if (detected && codes.includes(detected)) return detected;
  if (codes.includes(fallback)) return fallback;
  return codes[0] ?? fallback;
}
