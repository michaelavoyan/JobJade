import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, envObject } from "./util.ts";
import {
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
  type LlmProvider,
} from "../shared/providers.ts";
import type { SettingsView } from "../shared/api.ts";

export type { LlmProvider };

export interface Settings {
  provider?: LlmProvider;
  llmKey?: string;
  model?: string;
}

function settingsPath(): string {
  return join(configDir(), "settings.json");
}

export function loadSettings(): Settings {
  try {
    return JSON.parse(readFileSync(settingsPath(), "utf8")) as Settings;
  } catch {
    return {};
  }
}

const managedProviderValues = new Map<string, string>();
let managedModelValue: string | null = null;
/** Ambient provider keys hidden while Settings explicitly selects another one. */
const suppressedAmbient = new Map<string, string>();

function restoreSuppressed(env: Record<string, string | undefined>): void {
  for (const [key, value] of suppressedAmbient) {
    if (env[key] === undefined) env[key] = value;
  }
  suppressedAmbient.clear();
}

/**
 * Apply saved settings over the environment without deleting unrelated `.env`
 * credentials. Only values this settings layer set are cleared or replaced.
 * An explicit provider+key pair takes precedence over ambient provider keys.
 */
export function applySettings(settings: Settings): void {
  const env = envObject();
  restoreSuppressed(env);
  for (const [key, value] of managedProviderValues) {
    if (env[key] === value) delete env[key];
  }
  managedProviderValues.clear();
  if (managedModelValue !== null && env.LLM_MODEL === managedModelValue) {
    delete env.LLM_MODEL;
  }
  managedModelValue = null;

  if (settings.provider && settings.llmKey) {
    const activeKey = LLM_PROVIDERS[settings.provider].envKey;
    for (const id of LLM_PROVIDER_IDS) {
      const key = LLM_PROVIDERS[id].envKey;
      if (key === activeKey) continue;
      const value = env[key];
      if (value) {
        suppressedAmbient.set(key, value);
        delete env[key];
      }
    }
    env[activeKey] = settings.llmKey;
    managedProviderValues.set(activeKey, settings.llmKey);
  }
  if (settings.model) {
    env.LLM_MODEL = settings.model;
    managedModelValue = settings.model;
  }
}

/** Clear settings-managed and ambient provider credentials (used by Clear data). */
export function clearProviderEnv(): void {
  const env = envObject();
  for (const [key, value] of managedProviderValues) {
    if (env[key] === value) delete env[key];
  }
  managedProviderValues.clear();
  managedModelValue = null;
  suppressedAmbient.clear();
  for (const id of LLM_PROVIDER_IDS) delete env[LLM_PROVIDERS[id].envKey];
  delete env.LLM_MODEL;
  delete env.LLM_PROXY;
}

/** Configure owner mode: proxy calls plus the baked model identity for score invalidation. */
export function applyOwnerMode(model: string): void {
  const env = envObject();
  env.LLM_PROXY = "1";
  if (model.trim()) env.LLM_MODEL = model.trim();
  else delete env.LLM_MODEL;
  // The owner model now owns LLM_MODEL; clearing saved user settings must not
  // delete it when the saved model happened to equal the owner model.
  managedModelValue = null;
}

export function saveSettings(settings: Settings): void {
  applySettings(settings);
  writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
}

/** What the page may know: never the key itself. */
export function settingsView(settings: Settings): SettingsView {
  return {
    provider: settings.provider ?? null,
    model: settings.model ?? null,
    hasLlmKey: Boolean(settings.llmKey),
  };
}
