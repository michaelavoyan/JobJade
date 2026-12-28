import { pickAvailableMarket } from "./market-detect.ts";

export type MarketLaunch = "public" | "debug";

/** One market option from the shared manifest/config contract. */
export interface MarketOption {
  code: string;
  label: string;
  launch: MarketLaunch;
}

export interface MarketOptionSource {
  code: string;
  label?: string;
  launch: MarketLaunch;
}

export type MarketAvailability = "available" | "coming-soon";

export interface VisibleMarketOption extends MarketOption {
  availability: MarketAvailability;
}

/** Derive display labels and launch gates from one manifest/config source. */
export function marketOptions(sources: readonly MarketOptionSource[]): MarketOption[] {
  return sources.map((source) => ({
    code: source.code.trim().toLowerCase(),
    label: source.label?.trim() || source.code.trim().toUpperCase(),
    launch: source.launch,
  }));
}

/** The one rule for whether an option is selectable in this session. */
export function marketAvailability(
  option: MarketOption,
  debug: boolean,
): MarketAvailability {
  return option.launch === "public" || debug ? "available" : "coming-soon";
}

export function visibleMarketOptions(
  options: readonly MarketOption[],
  debug: boolean,
): VisibleMarketOption[] {
  return options.map((option) => ({
    ...option,
    availability: marketAvailability(option, debug),
  }));
}

/** Pick the detected market only when its option is launched publicly. */
export function pickLaunchedMarket(
  country: string | null,
  options: readonly MarketOption[],
  fallback?: string,
): string | null {
  const launched = options.filter((option) => option.launch === "public").map((option) => option.code);
  if (!launched.length) return null;
  if (fallback !== undefined) {
    const code = fallback.trim().toLowerCase();
    if (!launched.includes(code)) {
      throw new Error(`fallback market "${fallback}" is not launched`);
    }
  }
  const preferred = fallback?.trim().toLowerCase() ?? launched[0];
  return pickAvailableMarket(country, launched, preferred);
}
