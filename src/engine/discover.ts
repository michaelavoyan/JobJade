import { PROVIDER_DETECTORS, type Detection } from "./ingest/detect.ts";

export type { Detection };

/**
 * Turns a careers page URL into something the directory can store. Provider
 * URL parsing lives in each ingest module; this is only the generic detector
 * loop. Portals without public APIs are not scraped here.
 */
export async function detect(url: string, name?: string): Promise<Detection> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`not a URL: ${url}`);
  }
  for (const detector of PROVIDER_DETECTORS) {
    const found = await detector(parsed, name);
    if (found) return found;
  }
  const host = parsed.hostname.replace(/^www\./, "");
  throw new Error(`unsupported host: ${host}`);
}
