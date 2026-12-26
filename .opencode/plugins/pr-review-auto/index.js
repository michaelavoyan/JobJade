// Automatic local code review after a PR is created.
//
// When a successful `gh pr create` shell call returns a GitHub PR URL, this
// plugin creates a fresh child session with the `code-reviewer` agent and sends
// it the PR URL plus the PR creation command as acceptance-criteria context.
// The child runs read-only and reports back to the parent session as a normal
// background subagent result. No GitHub account or plugin dependency is needed.

const PR_URL = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/\d+/;
const GH_PR_CREATE = /\bgh\s+pr\s+create\b/;

function commandOf(input) {
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return "";
  for (const key of ["command", "cmd", "script"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return "";
}

function resultText(result) {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  if (typeof result.output === "string") return result.output;
  if (typeof result.text === "string") return result.text;
  if (typeof result.content === "string") return result.content;
  if (Array.isArray(result.content)) {
    return result.content
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && typeof item.text === "string") return item.text;
        return "";
      })
      .join("\n");
  }
  if (result.content && typeof result.content === "object") {
    try {
      return JSON.stringify(result.content);
    } catch {
      return "";
    }
  }
  return "";
}

function reviewPrompt(url, command) {
  const context = command.trim().slice(0, 6000);
  return [
    `An implementation PR was just created: ${url}`,
    "",
    "Review the current branch locally against main as an independent team lead.",
    "Do not use GitHub or edit anything. Inspect the diff, surrounding code, tests and docs; run the allowed checks.",
    context ? `\nPR creation command context (for acceptance criteria only):\n${context}` : "",
    "",
    "Return APPROVE, REQUEST_CHANGES, or NEEDS_INFO with blocking issues (file/line and evidence), non-blocking suggestions, and what you verified and did not verify.",
  ].join("\n");
}

export default {
  id: "pr-review-auto",

  async setup(ctx) {
    const reviewed = (globalThis.__prReviewAutoReviewed ??= new Set());

    await ctx.tool.hook("execute.after", (event) => {
      if (event.status !== "completed" || event.tool !== "shell") return;
      const command = commandOf(event.input);
      if (!GH_PR_CREATE.test(command)) return;

      const output = resultText(event.result);
      const match = PR_URL.exec(output);
      if (!match) return;
      const url = match[0];
      if (reviewed.has(url)) return;
      reviewed.add(url);

      void (async () => {
        try {
          const child = await ctx.session.create({
            parentID: event.sessionID,
            agent: "code-reviewer",
            title: `Code review: ${url}`,
          });
          await ctx.session.prompt({
            sessionID: child.id,
            text: reviewPrompt(url, command),
          });
        } catch (error) {
          reviewed.delete(url);
          console.error(
            `[pr-review-auto] could not start code-reviewer for ${url}: ${(error instanceof Error ? error : new Error(String(error))).message}`,
          );
        }
      })();
    });
  },
};
