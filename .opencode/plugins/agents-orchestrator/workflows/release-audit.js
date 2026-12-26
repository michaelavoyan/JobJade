// Release audit mission using the generic agent runtime.

import { createRunStore, startOrContinueRun } from "../runtime.js";

const WORKFLOW = "release-audit";
const AGENT = "release-auditor";

export function normalizeVersion(value) {
  const raw = typeof value === "string" ? value.trim().replace(/^v/i, "") : "";
  return raw || "current";
}

export function buildInitialPrompt(state, extra = "") {
  const versionLine =
    state.version === "current"
      ? "Target version: current package version (read package.json)."
      : `Target version: v${state.version}`;
  const lines = [
    `Release audit: ${versionLine}`,
    "",
    "Task / acceptance criteria:",
    state.task,
    "",
    "Work locally and read-only. Do not use GitHub, network services, or create tags/releases.",
    "Audit against docs/RELEASE.md: matching package.json and package-lock.json versions, complete docs/releases/<tag>.md with what changed/verified/not verified/limits, required CI workflow checks, local tag absence for new releases, and scope/public-content hygiene.",
  ];
  if (extra.trim()) lines.push("", "Additional context from the implementer:", extra.trim());
  lines.push(
    "",
    "Return APPROVE, REQUEST_CHANGES, or NEEDS_INFO with blocking issues (file/line + evidence), non-blocking suggestions, and what you verified and did not verify.",
  );
  return lines.join("\n");
}

export function buildFollowUpPrompt(state, round, message) {
  return [
    `Release audit round ${round} for ${state.version === "current" ? "the current package version" : `v${state.version}`}`,
    "",
    "Implementer response / changes for this round:",
    message.trim() || "Please re-review the current release state and prior findings.",
    "",
    "Re-check the current files, versions, release notes and git state locally and read-only. Return an updated APPROVE, REQUEST_CHANGES, or NEEDS_INFO verdict with evidence.",
  ].join("\n");
}

export async function registerReleaseAuditWorkflow(ctx) {
  const store = createRunStore(ctx);

  await ctx.tool.transform((editor) => {
    editor.add({
      name: "release_audit",
      description:
        "Start or continue an independent local release-readiness audit for a version (checks versions, release notes, workflow requirements and scope). Pass version; message sends a follow-up round (max two).",
      input: {
        type: "object",
        properties: {
          version: {
            type: "string",
            description: "Target version X.Y.Z or vX.Y.Z (default: current package version)",
          },
          task: { type: "string", description: "Additional audit scope or acceptance criteria" },
          message: {
            type: "string",
            description: "Changes or evidence for a follow-up audit round",
          },
        },
        additionalProperties: false,
      },
      options: { codemode: true },
      execute: async (input, context) => {
        const version = normalizeVersion(input?.version);
        const task = String(input?.task ?? "");
        const message = String(input?.message ?? "");
        const state = await startOrContinueRun(ctx, {
          store,
          workflow: WORKFLOW,
          key: version,
          agent: AGENT,
          parentSessionID: context.sessionID,
          task,
          defaultTask: `Audit release readiness for ${version === "current" ? "the current package version" : `v${version}`}.`,
          message,
          metadata: { version },
          title: `Release audit: ${version}`,
          buildInitialPrompt,
          buildFollowUpPrompt,
        });
        return {
          content: JSON.stringify({
            ok: true,
            workflow: WORKFLOW,
            version,
            round: state.rounds,
            sessionID: state.sessionID,
            state: state.status,
          }),
        };
      },
    });
  });
}
