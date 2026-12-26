import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

// Generic multi-agent run orchestration: persisted state, child-session
// start/continue, and round limits. Mission workflows define their own input
// contracts and prompts; specialists stay narrow agents.

export const DEFAULT_MAX_ROUNDS = 2;
const DEFAULT_NAMESPACE = "orchestrator";
/** Only the primary build agent may invoke orchestrator plugin tools. */
const execFileAsync = promisify(execFile);
const ORCHESTRATOR_CALLERS = new Set(["build"]);

export function requireOrchestratorCaller(context) {
  const agent = typeof context?.agent === "string" ? context.agent : "";
  if (!ORCHESTRATOR_CALLERS.has(agent)) {
    throw new Error(
      `agents-orchestrator: caller agent "${agent || "unknown"}" is not allowed to start or continue agent runs`,
    );
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function storageScope(directory) {
  return createHash("sha1").update(String(directory ?? "")).digest("hex").slice(0, 8);
}

export function createRunStore(ctx, namespace = DEFAULT_NAMESPACE) {
  const scope = storageScope(ctx.location?.directory);
  const keyOf = (workflow, key) => `${namespace}:${scope}:${workflow}:${key}`;
  return {
    async get(workflow, key) {
      const value = await ctx.storage.get(keyOf(workflow, key));
      return value && typeof value === "object" ? value : null;
    },
    async set(workflow, key, state) {
      await ctx.storage.set(keyOf(workflow, key), state);
    },
    async remove(workflow, key) {
      await ctx.storage.remove(keyOf(workflow, key));
    },
  };
}

export function makeRunState(input) {
  const now = nowIso();
  return {
    workflow: input.workflow,
    key: input.key,
    agent: input.agent,
    parentSessionID: input.parentSessionID,
    sessionID: null,
    rounds: 0,
    maxRounds: input.maxRounds ?? DEFAULT_MAX_ROUNDS,
    status: input.status ?? "pending",
    createdAt: now,
    updatedAt: now,
    ...(input.metadata ?? {}),
  };
}

export async function saveRun(store, state, patch = {}) {
  const next = { ...state, ...patch, updatedAt: nowIso() };
  await store.set(next.workflow, next.key, next);
  return next;
}

export async function currentGitScope(cwd, signal) {
  try {
    const { stdout: branch } = await execFileAsync(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd, signal, maxBuffer: 100_000 },
    );
    const b = branch.trim();
    if (b && b !== "HEAD") return b;
  } catch {
    /* fall through */
  }
  try {
    const { stdout: sha } = await execFileAsync(
      "git",
      ["rev-parse", "--short", "HEAD"],
      { cwd, signal, maxBuffer: 100_000 },
    );
    const s = sha.trim();
    if (s) return `detached@${s}`;
  } catch {
    /* fall through */
  }
  return "current";
}

function cleanScope(value) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300)
    : "";
}

export function normalizeScope(value, fallback = "") {
  const raw = cleanScope(value);
  if (!raw || raw.toLowerCase() === "current") return cleanScope(fallback) || "current";
  return raw;
}

function assertRunState(state) {
  if (!state || typeof state !== "object") throw new Error("orchestrator: invalid run state");
  if (typeof state.workflow !== "string" || typeof state.key !== "string" || typeof state.agent !== "string") {
    throw new Error("orchestrator: run state is missing workflow, key or agent");
  }
  const maxRounds = Number(state.maxRounds ?? DEFAULT_MAX_ROUNDS);
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > DEFAULT_MAX_ROUNDS) {
    throw new Error(`orchestrator: invalid maxRounds for ${state.workflow}:${state.key}`);
  }
  if (typeof state.task !== "string" || !state.task.trim()) {
    throw new Error(`orchestrator: run ${state.workflow}:${state.key} has no task`);
  }
}

export async function startRun(ctx, { store, state, prompt, title }) {
  assertRunState(state);
  if (state.sessionID) {
    throw new Error(
      `orchestrator: run ${state.workflow}:${state.key} already has session ${state.sessionID}`,
    );
  }
  if (!state.parentSessionID) {
    throw new Error(`orchestrator: run ${state.workflow}:${state.key} is missing parent session`);
  }
  const child = await ctx.session.create({
    parentID: state.parentSessionID,
    agent: state.agent,
    title: title ?? `${state.workflow}: ${state.key}`.slice(0, 120),
  });
  try {
    await ctx.session.prompt({ sessionID: child.id, text: prompt });
  } catch (error) {
    await ctx.session.remove({ sessionID: child.id }).catch(() => {});
    throw error;
  }
  const next = {
    ...state,
    sessionID: child.id,
    rounds: 1,
    status: "running",
    updatedAt: nowIso(),
  };
  delete next.error;
  await store.set(next.workflow, next.key, next);
  return next;
}

export async function startOrContinueRun(
  ctx,
  {
    store,
    workflow,
    key,
    agent,
    parentSessionID,
    task,
    defaultTask = "",
    message = "",
    metadata = {},
    title,
    buildInitialPrompt,
    buildFollowUpPrompt,
    maxRounds = DEFAULT_MAX_ROUNDS,
    context,
  },
) {
  requireOrchestratorCaller(context);
  let state = await store.get(workflow, key);
  if (
    state &&
    (state.workflow !== workflow ||
      state.key !== key ||
      state.agent !== agent ||
      Number(state.maxRounds ?? maxRounds) > DEFAULT_MAX_ROUNDS)
  ) {
    throw new Error(`orchestrator: stored run state does not match ${workflow}:${key}`);
  }
  const cleanTask = typeof task === "string" ? task.trim() : "";
  if (!state) {
    const initialTask = cleanTask || (typeof defaultTask === "string" ? defaultTask.trim() : "");
    if (!initialTask) throw new Error(`${workflow}: task is required when no run state exists`);
    state = makeRunState({
      workflow,
      key,
      agent,
      parentSessionID,
      maxRounds,
      status: "pending",
      metadata: { ...metadata, task: initialTask },
    });
  } else {
    state = {
      ...state,
      ...metadata,
      ...(cleanTask ? { task: cleanTask } : {}),
    };
  }

  assertRunState(state);
  if (state.sessionID) {
    return continueRun(ctx, {
      store,
      state,
      prompt: buildFollowUpPrompt(state, Number(state.rounds ?? 0) + 1, message),
    });
  }
  state = { ...state, parentSessionID: parentSessionID || state.parentSessionID };
  return startRun(ctx, {
    store,
    state,
    title: title ?? `${workflow}: ${key}`,
    prompt: buildInitialPrompt(state, message),
  });
}

export async function continueRun(ctx, { store, state, prompt }) {
  if (!state.sessionID) {
    throw new Error(`orchestrator: run ${state.workflow}:${state.key} has no reviewer session`);
  }
  const maxRounds = Number(state.maxRounds ?? DEFAULT_MAX_ROUNDS);
  const nextRound = Number(state.rounds ?? 0) + 1;
  if (nextRound > maxRounds) {
    throw new Error(
      `orchestrator: maximum ${maxRounds} review rounds reached for ${state.key}; escalate to the user`,
    );
  }
  await ctx.session.prompt({ sessionID: state.sessionID, text: prompt });
  const next = {
    ...state,
    rounds: nextRound,
    status: "running",
    updatedAt: nowIso(),
  };
  delete next.error;
  await store.set(next.workflow, next.key, next);
  return next;
}
