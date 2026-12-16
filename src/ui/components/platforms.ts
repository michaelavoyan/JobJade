/**
 * Formats the platforms the engine says this market reads.
 *
 * The names come from `StateResponse.sources`; there is no second catalog here,
 * so a new adapter cannot be forgotten in the page.
 */
import { tGlobal } from "../i18n/index.ts";

export function platformList(sources: { label: string }[]): string {
  const labels = [...new Set(sources.map((source) => source.label))].sort((a, b) =>
    a.localeCompare(b),
  );
  if (!labels.length) return tGlobal("the public company directory");
  if (labels.length === 1) return labels[0];
  return tGlobal("{list} and {last}", { list: labels.slice(0, -1).join(", "), last: labels[labels.length - 1] });
}
