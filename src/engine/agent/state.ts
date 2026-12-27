import type { Db } from "../../storage/db.ts";
import { agentMetrics, listBoards } from "../../storage/db.ts";
import type { AgentState } from "./plan.ts";

export interface StateOptions {
  threshold: number;
  providerConfigured: boolean;
  /** Injected so the state can be tested without waiting a week. */
  now?: Date;
}

function daysBetween(from: string, to: Date): number {
  return Math.floor((to.getTime() - new Date(from).getTime()) / 86_400_000);
}

/** Everything the planner is allowed to know, read from the database. */
export function agentState(db: Db, options: StateOptions): AgentState {
  const now = options.now ?? new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString();

  const metrics = agentMetrics(db, {
    threshold: options.threshold,
    sinceWeek: weekAgo,
    sinceMonth: monthAgo,
  });

  return {
    boards: listBoards(db).length,
    matchesLast7: metrics.matchesLast7,
    spendLast30Usd: metrics.spendLast30Usd,
    providerConfigured: options.providerConfigured,
    daysSinceDiscovery: metrics.lastDiscoveryAt
      ? daysBetween(metrics.lastDiscoveryAt, now)
      : null,
  };
}
