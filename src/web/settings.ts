import { readFileSync, writeFileSync } from "./shims/fs.ts";
import { envObject } from "../engine/util.ts";
import {
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
  type LlmProvider,
} from "../shared/providers.ts";

export type { LlmProvider };

export interface Settings {
  provider?: LlmProvider;
  llmKey?: string;
  model?: string;
}

const FILE = "/config/settings.json";

export function loadSettings(): Settings {
  try {
    return JSON.parse(readFileSync(FILE, "utf8") as string) as Settings;
  } catch {
    return {};
  }
}

export function applySettings(settings: Settings): void {
  const env = envObject();
  for (const id of LLM_PROVIDER_IDS) delete env[LLM_PROVIDERS[id].envKey];
  delete env.LLM_MODEL;

  if (settings.provider && settings.llmKey) {
    env[LLM_PROVIDERS[settings.provider].envKey] = settings.llmKey;
  }
  if (settings.model) env.LLM_MODEL = settings.model;
}

/** Configure owner mode: proxy calls plus the baked model identity for score invalidation. */
export function applyOwnerMode(model: string): void {
  const env = envObject();
  env.LLM_PROXY = "1";
  if (model.trim()) env.LLM_MODEL = model.trim();
  else delete env.LLM_MODEL;
}

export function saveSettings(settings: Settings): void {
  applySettings(settings);
  writeFileSync(FILE, JSON.stringify(settings, null, 2));
}

/** What the page may know: never the key itself. */
export function settingsView(settings: Settings): Record<string, unknown> {
  return {
    provider: settings.provider ?? null,
    model: settings.model ?? null,
    hasLlmKey: Boolean(settings.llmKey),
  };
}
