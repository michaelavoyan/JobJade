import type { Db } from "../../storage/db.ts";
import { decisions, latestBoardYield, policyHistory } from "../../storage/db.ts";
import type { PolicyRecord, YieldRow } from "../../storage/db.ts";
import { STAGES, type Stage } from "../types.ts";
import { provider } from "../score/llm.ts";
import { numEnv } from "../util.ts";
import type { AgentPolicy, AgentState } from "./plan.ts";
import { agentState } from "./state.ts";

/** Agent policy read once from the same environment keys for every entry point. */
export function agentPolicyFromEnv(): AgentPolicy {
  return {
    monthlyCapUsd: numEnv("AGENT_MONTHLY_CAP_USD", 5),
    minMatchesPerWeek: numEnv("AGENT_MIN_MATCHES", 3),
    discoveryLimit: numEnv("AGENT_DISCOVERY_LIMIT", 40),
  };
}

export interface AgentContext {
  policy: AgentPolicy;
  state: AgentState;
}

/** Policy and measured state shared by `agent` and `agent-status`. */
export function agentContext(db: Db): AgentContext {
  return {
    policy: agentPolicyFromEnv(),
    state: agentState(db, {
      threshold: numEnv("MIN_SCORE", 65),
      providerConfigured: Boolean(provider()),
    }),
  };
}

export interface AgentOutcome {
  stage: Stage;
  count: number;
}

// shortlisted is the initial shortlist, not a funnel outcome.
const OUTCOME_STAGES: readonly Stage[] = STAGES.filter((stage) => stage !== "shortlisted");

export interface AgentStatus extends AgentContext {
  yields: YieldRow[];
  lastPolicy: PolicyRecord | null;
  outcomes: AgentOutcome[];
}

/** Typed status snapshot for the `agent-status` command. */
export function agentStatus(db: Db): AgentStatus {
  const context = agentContext(db);
  const labels = decisions(db);
  return {
    ...context,
    yields: latestBoardYield(db),
    lastPolicy: policyHistory(db, 1)[0] ?? null,
    outcomes: OUTCOME_STAGES.map((stage) => ({
      stage,
      count: labels.filter((entry) => entry.label === stage).length,
    })),
  };
}
