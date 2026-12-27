/** Resolve the company-index CI matrix from the generated market manifest. */
import { isIndexMarket, MARKET_MANIFEST, type MarketManifestEntry } from "../src/shared/market-manifest.ts";

export interface IndexMatrixEntry {
  market: string;
  slug: string;
  legacy_root: boolean;
}

export function buildIndexMatrix(
  input: string | undefined,
  entries: readonly MarketManifestEntry[] = MARKET_MANIFEST,
): { include: IndexMatrixEntry[] } {
  const requested = (input ?? "").trim();
  if (!requested) {
    return {
      include: entries.map((entry) => ({
        market: entry.code,
        slug: entry.slug,
        legacy_root: Boolean(entry.legacyRootIndex),
      })),
    };
  }
  const code = requested.toUpperCase();
  if (!isIndexMarket(code, entries)) {
    throw new Error(`unknown market "${requested}". Available: ${entries.map((entry) => entry.code).join(", ")}`);
  }
  const entry = entries.find((candidate) => candidate.code.toUpperCase() === code)!;
  return {
    include: [
      {
        market: entry.code,
        slug: entry.slug,
        legacy_root: Boolean(entry.legacyRootIndex),
      },
    ],
  };
}

function main(): void {
  const matrix = buildIndexMatrix(process.env.MARKET_INPUT);
  process.stdout.write(`matrix=${JSON.stringify(matrix)}\n`);
}

if (process.argv[1]?.endsWith("market-matrix.ts")) main();
