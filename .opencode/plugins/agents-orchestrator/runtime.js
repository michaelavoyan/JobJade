// Generic multi-agent run orchestration: persisted state, child-session
// start/continue, and round limits. Mission workflows define their own input
// contracts and prompts; specialists stay narrow agents.

export const DEFAULT_MAX_ROUNDS = 2;
const DEFAULT_NAMESPACE = "orchestrator";

export function nowIso() {
  return new Date().toISOString();
}

export function createRunStore(ctx, namespace = DEFAULT_NAMESPACE) {
  const keyOf = (workflow, key) => `${namespace}:${workflow}:${key}`;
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

export async function startRun(ctx, { store, state, prompt, title }) {
  if (state.sessionID) {
    throw new Error(
      `orchestrator: run ${state.workflow}:${state.key} already has session ${state.sessionID}`,
    );
  }
  if (!state.agent || !state.parentSessionID) {
    throw new Error(`orchestrator: run ${state.workflow}:${state.key} is missing agent or parent session`);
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
  },
) {
  let state = await store.get(workflow, key);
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

  if (state.sessionID) {
    return continueRun(ctx, {
      store,
      state,
      prompt: buildFollowUpPrompt(state, Number(state.rounds ?? 0) + 1, message),
    });
  }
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
