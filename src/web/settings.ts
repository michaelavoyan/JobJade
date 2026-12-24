import { readFileSync, writeFileSync } from "./shims/fs.ts";
import { envObject } from "../engine/util.ts";
import {
  DEFAULT_DESCRIPTION_CHARS,
  MAX_DESCRIPTION_CHARS,
  MIN_DESCRIPTION_CHARS,
} from "../engine/score/prompt.ts";

export type LlmProvider = "anthropic" | "opencode" | "deepseek" | "openai";

export interface Settings {
  provider?: LlmProvider;
  llmKey?: string;
  model?: string;
  /** Owner debug: characters of each posting description sent to scoring. */
  descriptionChars?: number;
}

const FILE = "/config/settings.json";
const LLM_KEYS = {
  anthropic: "ANTHROPIC_API_KEY",
  opencode: "OPENCODE_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  openai: "OPENAI_API_KEY",
} as const;

export function clampDescriptionChars(value: unknown): number | undefined {
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(MAX_DESCRIPTION_CHARS, Math.max(MIN_DESCRIPTION_CHARS, Math.round(n)));
}

export function loadSettings(): Settings {
  try {
    return JSON.parse(readFileSync(FILE, "utf8") as string) as Settings;
  } catch {
    return {};
  }
}

export function applySettings(settings: Settings): void {
  const env = envObject();
  for (const key of Object.values(LLM_KEYS)) delete env[key];
  delete env.LLM_MODEL;
  delete env.SCORE_DESCRIPTION_CHARS;

  if (settings.provider && settings.llmKey) {
    env[LLM_KEYS[settings.provider]] = settings.llmKey;
  }
  if (settings.model) env.LLM_MODEL = settings.model;
  const descriptionChars = clampDescriptionChars(settings.descriptionChars);
  if (descriptionChars !== undefined) {
    env.SCORE_DESCRIPTION_CHARS = String(descriptionChars);
  }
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
    descriptionChars:
      clampDescriptionChars(settings.descriptionChars) ?? DEFAULT_DESCRIPTION_CHARS,
  };
}
