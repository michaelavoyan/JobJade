import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { templatesDir } from "./util.ts";
import type { MarketManifestEntry } from "../shared/market-manifest.ts";
import { MARKET_MANIFEST } from "../shared/market-manifest.ts";
import { marketOptions, type MarketOption } from "../shared/market-detect.ts";

/** Countries that ship a template (or seeded virtual files in the browser). */
export function availableMarkets(dir = templatesDir()): string[] {
  return readdirSync(dir)
    .filter((file) => /^market\..+\.yaml$/.test(file))
    .map((file) => file.slice("market.".length, -".yaml".length))
    .sort();
}

/** Market labels and launch gates for the state contract. */
export function availableMarketOptions(dir = templatesDir()): MarketOption[] {
  const known = new Map(marketOptions(MARKET_MANIFEST).map((option) => [option.code, option]));
  return availableMarkets(dir).map(
    (code) =>
      known.get(code) ?? {
        code,
        label: code.toUpperCase(),
        launched: false,
        debugOnly: true,
      },
  );
}

/** Browser template seeding entries: profile plus every generated market template. */
export function templateSeedFiles(
  manifest: readonly Pick<MarketManifestEntry, "file" | "template">[],
  profileText: string,
): [string, string][] {
  return [
    ["/templates/profile.yaml", profileText],
    ...manifest.map((entry): [string, string] => [
      `/templates/${entry.file}`,
      entry.template,
    ]),
  ];
}

export interface InitResult {
  created: string[];
  kept: string[];
  market: string;
}

/**
 * Seeds a config directory from the templates. Copies only what is missing, so
 * running it twice is safe, and it never creates a company file: the tenant
 * directory in the database owns that.
 */
export function initConfig(dir: string, market: string): InitResult {
  const markets = availableMarkets();
  if (!markets.includes(market)) {
    throw new Error(`unknown market "${market}". Available: ${markets.join(", ")}`);
  }

  const plan: [string, string][] = [
    ["profile.yaml", "profile.yaml"],
    [`market.${market}.yaml`, "market.yaml"],
  ];

  mkdirSync(dir, { recursive: true });
  const created: string[] = [];
  const kept: string[] = [];

  for (const [from, to] of plan) {
    const dest = join(dir, to);
    if (existsSync(dest)) {
      kept.push(to);
      continue;
    }
    copyFileSync(join(templatesDir(), from), dest);
    created.push(to);
  }

  return { created, kept, market };
}
