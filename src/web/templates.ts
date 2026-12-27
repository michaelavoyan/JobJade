import profile from "../../templates/profile.yaml?raw";
import { MARKET_MANIFEST } from "../shared/market-manifest.ts";
import { templateSeedFiles } from "../engine/setup.ts";
import { writeFileSync } from "./shims/fs.ts";

/** Templates ship as text, so `initConfig` can copy them without a server. */
export function seedTemplates(): void {
  const files = templateSeedFiles(MARKET_MANIFEST, profile);
  // Always refresh defaults: config/ keeps user edits, while templates/ is
  // read-only shipped content that may gain new fields in an update.
  for (const [path, content] of files) {
    writeFileSync(path, content);
  }
}
