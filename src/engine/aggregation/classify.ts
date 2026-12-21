/**
 * Incremental segment classification for discovered employer boards.
 *
 * Only new/unclassified boards are sent to the model, in bounded batches and
 * constrained to the shared taxonomy. Results are cached in the aggregation
 * catalog, so a weekly rebuild does not reclasify boards it already knows.
 */
import { SEGMENTS, SEGMENT_IDS, normalizeSegmentIds } from "../../shared/segments.ts";
import { chat, type ChatResult } from "../score/llm.ts";
import { extractJson } from "../score/json.ts";

export interface BoardEvidence {
  key: string;
  name: string;
  titles: string[];
}

export interface ClassifyOptions {
  chatFn?: (system: string, user: string, maxTokens?: number) => Promise<ChatResult>;
  allowedSegments?: readonly string[];
  batchSize?: number;
}

function systemPrompt(allowed: readonly string[]): string {
  const lines = SEGMENTS.filter((segment) => allowed.includes(segment.id)).map(
    (segment) => `- ${segment.id}: ${segment.label} — ${segment.context}`,
  );
  return `You classify employers into industry segments.
Allowed segments:
${lines.join("\n")}

Return ONLY JSON:
{"results":[{"key":"<copy the provided key>","segments":["segment_id"]}]}

Rules:
1. Use 0-3 ids only from the allowed segments list. Never invent an id.
2. Classify the employer from its board name and sample open-role titles; do not guess from a short or ambiguous name alone.
3. Return an empty segments array when the evidence is not clear.
4. Keep every input key exactly once; do not add commentary.`;
}

function cleanTitles(titles: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of titles) {
    const title = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
    if (title && !out.includes(title)) out.push(title);
  }
  return out;
}

export async function classifyBoardSegments(
  evidence: BoardEvidence[],
  options: ClassifyOptions = {},
): Promise<Map<string, string[]>> {
  const allowed = options.allowedSegments ?? SEGMENT_IDS;
  const chatFn = options.chatFn ?? chat;
  const batchSize = Math.max(1, options.batchSize ?? 20);
  const system = systemPrompt(allowed);
  const results = new Map<string, string[]>();
  if (!evidence.length) return results;

  for (let start = 0; start < evidence.length; start += batchSize) {
    const chunk = evidence.slice(start, start + batchSize);
    const keys = new Set(chunk.map((item) => item.key));
    const user = JSON.stringify({
      boards: chunk.map((item) => ({
        key: item.key,
        name: item.name.slice(0, 160),
        titles: cleanTitles(item.titles),
      })),
    });
    const reply = await chatFn(system, user, 2048);
    const parsed = extractJson(reply.text) as { results?: unknown } | null;
    if (!parsed) throw new Error("the segment classifier returned no JSON");
    const rows = Array.isArray(parsed.results) ? parsed.results : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      const key = typeof record.key === "string" ? record.key : "";
      if (!keys.has(key)) continue;
      results.set(key, normalizeSegmentIds(record.segments, 3, allowed));
    }
  }
  return results;
}
