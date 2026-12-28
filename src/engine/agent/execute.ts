import type { Db } from "../../storage/db.ts";
import {
  finishRun,
  recordPolicyRun,
  startRun,
} from "../../storage/db.ts";
import { discoverFromList } from "../discover-list.ts";
import { runCompanyListDiscovery } from "../discover-run.ts";
import { wikipediaCategoryNames } from "../company-list.ts";
import { loadMarket } from "../config.ts";
import { runCollect, runDigest, runScore } from "../pipeline.ts";
import { join } from "node:path";
import { backupIfNeeded } from "../backup.ts";
import { recordBoardYield } from "../boards.ts";
import { configDir, log, nowIso, numEnv } from "../util.ts";
import { policyVersion } from "./plan.ts";
import type { AgentPolicy, Plan } from "./plan.ts";

export interface AgentDeps {
  discoverFromList: typeof discoverFromList;
  loadMarket: typeof loadMarket;
  runCollect: typeof runCollect;
  runScore: typeof runScore;
  runDigest: typeof runDigest;
  backup: (db: Db) => string;
}

export interface AgentResult {
  boardsAdded: number;
  collected: number;
  scored: number;
  matches: number;
}

const real: AgentDeps = {
  discoverFromList,
  loadMarket,
  runCollect,
  runScore,
  runDigest,
  backup: (db) => {
    const snap = backupIfNeeded(db, join(configDir(), "backups"));
    return snap.path ?? "not needed · decisions unchanged";
  },
};

/**
 * Execute a plan with the existing commands. No new behaviour lives here:
 * every step is a function the CLI already exposed, and the result is recorded
 * as a run plus a policy row so a plan can be read back later.
 */
export async function executePlan(
  db: Db,
  plan: Plan,
  policy: AgentPolicy,
  deps: Partial<AgentDeps> = {},
): Promise<AgentResult> {
  const d = { ...real, ...deps };
  const result: AgentResult = { boardsAdded: 0, collected: 0, scored: 0, matches: 0 };
  const startedAt = nowIso();
  const runId = startRun(db);
  log(`backup: ${d.backup(db)}`);
  let newJobs = 0;
  let fetchedBoards: Record<string, number> | undefined;
  let filtered = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;

  try {
    for (const action of plan.actions) {
      if (action.kind === "discover") {
        let categories: readonly string[] = [];
        try {
          categories = d.loadMarket().company_list_categories ?? [];
        } catch {
          // No readable config: the injected list provider can still run.
        }
        const found = await runCompanyListDiscovery(db, {
          limit: policy.discoveryLimit,
          categories,
          ttlDays: Math.max(0, numEnv("COMPANY_LIST_TTL_DAYS", 7)),
          discover: d.discoverFromList,
          loadCategoryNames: wikipediaCategoryNames,
        });
        result.boardsAdded = found.fresh.length;
      } else if (action.kind === "collect") {
        const summary = await d.runCollect(db);
        result.collected = summary.fetched;
        newJobs = summary.inserted;
        fetchedBoards = summary.fetchedBoards;
      } else if (action.kind === "score") {
        const summary = await d.runScore(db);
        result.scored = summary.scored;
        filtered = summary.evaluated - summary.eligible;
        tokensIn = summary.tokensIn;
        tokensOut = summary.tokensOut;
        costUsd = summary.costUsd;
      } else {
        result.matches = (await d.runDigest(db)).matches;
      }
    }

    const yields = recordBoardYield(db, {
      at: nowIso(),
      runStart: startedAt,
      threshold: numEnv("MIN_SCORE", 65),
      scored: result.scored > 0,
      fetched: fetchedBoards,
    });
    if (yields.retired.length) {
      log(`retired ${yields.retired.length} board(s): ${yields.retired.slice(0, 5).join(", ")}`);
    }

    finishRun(db, runId, {
      collected: result.collected,
      newJobs,
      filtered,
      scored: result.scored,
      tokensIn,
      tokensOut,
      costUsd,
    });
    recordPolicyRun(db, {
      version: policyVersion(policy),
      plan: JSON.stringify(plan),
      result: JSON.stringify(result),
      runId,
    });
    return result;
  } catch (err) {
    const yields = recordBoardYield(db, {
      at: nowIso(),
      runStart: startedAt,
      threshold: numEnv("MIN_SCORE", 65),
      scored: result.scored > 0,
      fetched: fetchedBoards,
    });
    if (yields.retired.length) {
      log(`retired ${yields.retired.length} board(s): ${yields.retired.slice(0, 5).join(", ")}`);
    }

    finishRun(db, runId, {
      collected: result.collected,
      newJobs,
      filtered,
      scored: result.scored,
      tokensIn,
      tokensOut,
      costUsd,
      errors: [{ source: "agent", message: (err as Error).message }],
    });
    // A failed plan is still a decision worth explaining later.
    recordPolicyRun(db, {
      version: policyVersion(policy),
      plan: JSON.stringify(plan),
      result: JSON.stringify({ error: (err as Error).message, ...result }),
      runId,
    });
    throw err;
  }
}
