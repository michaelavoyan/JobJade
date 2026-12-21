/**
 * A `.env` file is the shape people already have when they used the local
 * server. Import the keys the site can use and say what was ignored.
 */
export type LlmProvider = "anthropic" | "opencode" | "deepseek" | "openai";

export interface EnvImport {
  provider?: LlmProvider;
  llmKey?: string;
  model?: string;
}

export interface EnvImportResult {
  settings: EnvImport;
  used: string[];
  warnings: string[];
}

const PROVIDER_KEYS: [string, LlmProvider][] = [
  ["ANTHROPIC_API_KEY", "anthropic"],
  ["OPENCODE_API_KEY", "opencode"],
  ["DEEPSEEK_API_KEY", "deepseek"],
  ["OPENAI_API_KEY", "openai"],
];

function entries(text: string): Map<string, string> {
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
  const found = entries(text);
  const settings: EnvImport = {};
  const used: string[] = [];
  const warnings: string[] = [];
  const known = new Set<string>(["LLM_MODEL"]);

  const present = PROVIDER_KEYS.filter(([key]) => found.get(key));
  if (present.length) {
    const [key, provider] = present[0];
    settings.provider = provider;
    settings.llmKey = found.get(key);
    used.push(key);
    known.add(key);
    if (present.length > 1) {
      warnings.push(
        `${present
          .slice(1)
          .map(([name]) => name)
          .join(", ")} ignored; ${key} takes precedence, as in the local server.`,
      );
    }
  }
  for (const [key] of PROVIDER_KEYS) if (found.has(key)) known.add(key);

  const model = found.get("LLM_MODEL");
  if (model) {
    settings.model = model;
    used.push("LLM_MODEL");
  }

  for (const key of found.keys()) {
    if (!known.has(key) && !used.includes(key)) warnings.push(`${key} is not used by the site.`);
  }

  return { settings, used, warnings };
}
