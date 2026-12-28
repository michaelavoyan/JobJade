import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { templatesDir } from "./util.ts";
import type { MarketManifestEntry } from "../shared/market-manifest.ts";
import { marketOptions, type MarketOption, type MarketLaunch } from "../shared/market-options.ts";

/** Countries that ship a template (or seeded virtual files in the browser). */
export function availableMarkets(dir = templatesDir()): string[] {
  return readdirSync(dir)
    .filter((file) => /^market\..+\.yaml$/.test(file))
    .map((file) => file.slice("market.".length, -".yaml".length))
    .sort();
}

/** Market labels and launch gates read from the supplied template directory. */
export function availableMarketOptions(dir = templatesDir()): MarketOption[] {
  return availableMarkets(dir).flatMap((code) => {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = (parse(readFileSync(join(dir, `market.${code}.yaml`), "utf8")) ?? {}) as Record<string, unknown>;
    } catch {
      // A malformed template still lists its code through the conservative gate.
    }
    const launch: MarketLaunch = parsed.launch_state === "public" ? "public" : "debug";
    return marketOptions([
      {
        code,
        ...(typeof parsed.market_label === "string" ? { label: parsed.market_label } : {}),
        launch,
      },
    ]);
  });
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
