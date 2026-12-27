import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./util.ts";

/** YAML files included in an export/import bundle. */
export const CONFIG_BUNDLE_FILES = ["profile.yaml", "market.yaml", "tracks.yaml"] as const;
/** State files that a backup must not restore. */
export const CONFIG_CLEAR_FILES = ["run-plan.json", "settings.json"] as const;

export function readConfigText(name: string): string | null {
  const path = join(configDir(), name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export function writeConfigText(name: string, text: string): void {
  writeFileSync(join(configDir(), name), text, "utf8");
}

export function removeConfigFiles(names: readonly string[]): void {
  for (const name of names) rmSync(join(configDir(), name), { force: true });
}

export function snapshotConfigFiles(
  names: readonly string[],
): Map<string, string | undefined> {
  return new Map(names.map((name) => [name, readConfigText(name) ?? undefined]));
}

export function restoreConfigFiles(snapshot: Map<string, string | undefined>): void {
  for (const [name, text] of snapshot) {
    if (text === undefined) removeConfigFiles([name]);
    else writeConfigText(name, text);
  }
}
