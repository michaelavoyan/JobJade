import marketIl from "../../templates/market.il.yaml?raw";
import marketUs from "../../templates/market.us.yaml?raw";
import profile from "../../templates/profile.yaml?raw";
import { writeFileSync } from "./shims/fs.ts";

/** Templates ship as text, so `initConfig` can copy them without a server. */
export function seedTemplates(): void {
  const files: [string, string][] = [
    ["/templates/profile.yaml", profile],
    ["/templates/market.il.yaml", marketIl],
    ["/templates/market.us.yaml", marketUs],
  ];
  // Always refresh defaults: config/ keeps user edits, while templates/ is
  // read-only shipped content that may gain new fields in an update.
  for (const [path, content] of files) {
    writeFileSync(path, content);
  }
}
