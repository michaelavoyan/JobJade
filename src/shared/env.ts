/** Browser-safe `.env` parsing shared by Settings import and Node startup. */
import { LLM_PROVIDER_IDS, LLM_PROVIDERS, type LlmProvider } from "./providers.ts";

export type { LlmProvider };

export interface EnvImport {
  provider?: LlmProvider;
  llmKey?: string;
  model?: string;
}

export interface EnvWarning {
  key: string;
  vars?: Record<string, string>;
}

export interface EnvImportResult {
  settings: EnvImport;
  used: string[];
  warnings: EnvWarning[];
}

const PROVIDER_KEYS: [string, LlmProvider][] = LLM_PROVIDER_IDS.map((id) => [
  LLM_PROVIDERS[id].envKey,
  id,
]);

/** Parse KEY=value lines, optionally prefixed with `export`. */
export function parseEnvEntries(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const equals = line.indexOf("=");
    if (equals < 1) continue;
    const key = line.slice(0, equals).trim();
    let value = line.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) found.set(key, value);
  }
  return found;
}

export function parseEnv(text: string): EnvImportResult {
  const found = parseEnvEntries(text);
  const settings: EnvImport = {};
  const used: string[] = [];
  const warnings: EnvWarning[] = [];
  const known = new Set<string>(["LLM_MODEL"]);

  const present = PROVIDER_KEYS.filter(([key]) => found.get(key));
  if (present.length) {
    const [key, provider] = present[0];
    settings.provider = provider;
    settings.llmKey = found.get(key);
    used.push(key);
    known.add(key);
    if (present.length > 1) {
      warnings.push({
        key: "{ignored} ignored; {used} takes precedence, as in the local server.",
        vars: {
          ignored: present
            .slice(1)
            .map(([name]) => name)
            .join(", "),
          used: key,
        },
      });
    }
  }
  for (const [key] of PROVIDER_KEYS) if (found.has(key)) known.add(key);

  const model = found.get("LLM_MODEL");
  if (model) {
    settings.model = model;
    used.push("LLM_MODEL");
  }

  for (const key of found.keys()) {
    if (!known.has(key) && !used.includes(key)) {
      warnings.push({ key: "{key} is not used by the site.", vars: { key } });
    }
  }

  return { settings, used, warnings };
}
