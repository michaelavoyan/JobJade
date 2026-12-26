// Production smoke-test mission using the generic agent runtime.

import { createRunStore, startOrContinueRun } from "../runtime.js";

const WORKFLOW = "production-test";
const AGENT = "production-tester";

export function normalizeTarget(value) {
  const target = typeof value === "string" ? value.trim() : "";
  return (target || "https://jobjade.com").slice(0, 300);
}

export function buildInitialPrompt(state, extra = "") {
  const lines = [
    `Production test target: ${state.target}`,
    "",
    "Task / acceptance criteria:",
    state.task,
    "",
    "Work read-only against production. Run node scripts/health-check.ts and node scripts/production-smoke.ts (use --no-browser only if Chromium is unavailable). Never upload a CV, enter keys, start runs, send mutating requests, or trigger paid model/feed calls.",
  ];
  if (extra.trim()) lines.push("", "Additional context from the implementer:", extra.trim());
  lines.push(
    "",
    "Return PASS, FAIL, or NEEDS_INFO with exact check results, release version, blocking production issues and what you verified or could not verify.",
  );
  return lines.join("\n");
}

export function buildFollowUpPrompt(state, round, message) {
  return [
    `Production test round ${round} for ${state.target}`,
    "",
    "Implementer response / changes for this round:",
    message.trim() || "Please re-run the production checks and re-check prior findings.",
    "",
    "Re-run the read-only production checks locally and return an updated PASS, FAIL, or NEEDS_INFO verdict with evidence.",
  ].join("\n");
}

export async function registerProductionTestWorkflow(ctx) {
  const store = createRunStore(ctx);

  await ctx.tool.transform((editor) => {
    editor.add({
      name: "production_test",
      description:
        "Start or continue a fresh read-only production smoke test of jobjade.com using health-check and production-smoke scripts. Never mutates production or spends provider quota; message sends a follow-up round (max two).",
      input: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Production URL/target key (default: https://jobjade.com)",
          },
          task: { type: "string", description: "Scope, task and acceptance criteria" },
          message: {
            type: "string",
            description: "Changes or evidence for a follow-up test round",
          },
        },
        additionalProperties: false,
      },
      options: { codemode: true },
      execute: async (input, context) => {
        const target = normalizeTarget(input?.target);
        const task = String(input?.task ?? "");
        const message = String(input?.message ?? "");
        const state = await startOrContinueRun(ctx, {
          store,
          workflow: WORKFLOW,
          key: target,
          agent: AGENT,
          parentSessionID: context.sessionID,
          task,
          defaultTask: `Test production functionality of ${target} without mutating data or spending provider quota.`,
          message,
          metadata: { target },
          title: `Production test: ${target}`,
          buildInitialPrompt,
          buildFollowUpPrompt,
        });
        return {
          content: JSON.stringify({
            ok: true,
            workflow: WORKFLOW,
            target,
            round: state.rounds,
            sessionID: state.sessionID,
            state: state.status,
          }),
        };
      },
    });
  });
}
