// Production smoke-test mission using the generic agent runtime.

import { createRunStore, currentGitScope, normalizeScope, startOrContinueRun } from "../runtime.js";

const WORKFLOW = "production-test";
const AGENT = "production-tester";

const PRODUCTION_URL = "https://jobjade.com";

export function normalizeTarget(value) {
  const target =
    typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  return (target || PRODUCTION_URL).slice(0, 300);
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
    "Current task / acceptance criteria:",
    state.task,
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
          scope: {
            type: "string",
            description:
              "Run key/scope (default current branch@HEAD); live checks always target https://jobjade.com",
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
        let scope = normalizeScope(input?.scope);
        if (scope === "current") {
          scope = normalizeScope(input?.scope, await currentGitScope(ctx.location.directory, context.signal));
        }
        const task = String(input?.task ?? "");
        const message = String(input?.message ?? "");
        const state = await startOrContinueRun(ctx, {
          store,
          workflow: WORKFLOW,
          key: scope,
          agent: AGENT,
          parentSessionID: context.sessionID,
          task,
          defaultTask: `Test production functionality of ${PRODUCTION_URL} without mutating data or spending provider quota.`,
          message,
          metadata: { target: PRODUCTION_URL, scope },
          title: `Production test: ${PRODUCTION_URL}`,
          buildInitialPrompt,
          buildFollowUpPrompt,
          context,
        });
        return {
          content: JSON.stringify({
            ok: true,
            workflow: WORKFLOW,
            target: PRODUCTION_URL,
            scope,
            round: state.rounds,
            sessionID: state.sessionID,
            state: state.status,
          }),
        };
      },
    });
  });
}
