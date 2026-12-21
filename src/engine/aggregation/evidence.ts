/**
 * Minimal board evidence for segment classification: board identity plus a
 * bounded sample of current open-role titles. No posting body is stored.
 */
import type { Market } from "../config.ts";
import type { IndexBoard } from "../../index/schema.ts";
import { boardToCompany } from "../discovery.ts";
import { collect as realCollect, SOURCES } from "../ingest/index.ts";
import type { BoardEvidence } from "./classify.ts";

export interface EvidenceOptions {
  collect?: typeof realCollect;
  maxTitles?: number;
}

function marketFor(board: IndexBoard, market: Market): Market {
  const sources: Market["sources"] = {};
  for (const source of SOURCES) {
    sources[source.name] = { enabled: source.name === board.ats };
  }
  return { ...market, sources };
}

export async function sampleBoardEvidence(
  boards: IndexBoard[],
  market: Market,
  options: EvidenceOptions = {},
): Promise<BoardEvidence[]> {
  const collectFn = options.collect ?? realCollect;
  const maxTitles = Math.max(1, options.maxTitles ?? 8);

  return Promise.all(
    boards.map(async (board) => {
      const evidence: BoardEvidence = {
        key: `${board.ats}:${board.ident}`,
        name: board.name,
        titles: [],
      };
      try {
        const result = await collectFn(
          [boardToCompany(board)],
          marketFor(board, market),
        );
        const titles: string[] = [];
        for (const job of result.jobs) {
          const title = String(job.title ?? "").trim();
          if (title && !titles.includes(title)) titles.push(title);
          if (titles.length >= maxTitles) break;
        }
        evidence.titles = titles;
      } catch {
        // Classification falls back to the board name when evidence is unavailable.
      }
      return evidence;
    }),
  );
}
