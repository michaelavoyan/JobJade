import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { DEFAULT_WORKFLOWS, watchedWorkflowsFromArgs } from "../scripts/workflow-health.ts";

const root = resolve(import.meta.dirname, "..");
const read = (path: string) => parse(readFileSync(resolve(root, path), "utf8")) as Record<string, any>;

test("the required check runs the declared floor and cannot write", () => {
  const wf = read(".github/workflows/test.yml");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.ok(wf.jobs.test, "the required check exists");
  assert.equal(wf.jobs.test.steps[1].with["node-version"], 24);
  assert.ok(wf.jobs["test-next"], "the newer line is watched");
  assert.ok(wf.jobs.audit, "dependency advisories are visible");
  assert.ok(wf.jobs.size, "PR size is reported on the summary");
  const runs = (wf.jobs.test.steps as { run?: string }[]).map((s) => s.run ?? "").join("\n");
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts.pretest, "npm run build:ui", "npm test builds the UI through pretest");
  assert.match(runs, /npm test/, "the required job runs tests and its pretest UI build");
  assert.doesNotMatch(runs, /npm run build:ui/, "the test job does not build the UI twice");
  assert.match(runs, /test:ui/, "and runs its tests");
  assert.match(runs, /build:web/, "the required job builds the local-first site");
  assert.match(runs, /check:markets/, "the required job verifies the generated market manifest");
  assert.match(JSON.stringify(wf.jobs.test.steps), /IS_SETTINGS_ON/, "the flag is required");
  assert.doesNotMatch(JSON.stringify(wf), /secrets\./, "PR jobs never receive a repository secret");
});

test("the web smoke job also runs the local-server browser smoke", () => {
  const wf = read(".github/workflows/test.yml");
  const web = wf.jobs.web;
  const steps = JSON.stringify(web.steps);
  assert.match(steps, /build:ui/, "the local server serves the built UI");
  assert.match(steps, /test:server/, "the local-server browser smoke runs with Chromium");
});

test("deployment is a version tag, not every merge", () => {
  const wf = read(".github/workflows/deploy.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["push", "workflow_dispatch"]);
  assert.deepEqual(wf.on.push.tags, ["v*"], "a tag is the deploy trigger");
  assert.equal(wf.on.push.branches, undefined, "a merge alone deploys nothing");
  assert.equal(wf.on.workflow_dispatch.inputs.tag.required, true, "manual deploy names a tag");
  assert.match(wf.env.TAG, /workflow_dispatch/);
  assert.match(wf.env.TAG, /inputs\.tag/);
  assert.equal(wf.jobs.deploy.steps[0].with.ref, wf.env.TAG, "deploy checks out the validated tag");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.concurrency.group, "deploy-production");
  assert.equal(wf.concurrency["cancel-in-progress"], false, "deploys never overlap");
  assert.equal(wf.jobs.deploy.needs, "verify");

  const verifySteps = wf.jobs.verify.steps as { run?: string; uses?: string; with?: Record<string, string> }[];
  const verifyAction = verifySteps.find((step) => step.uses === "./.github/actions/validate-release-tag");
  assert.ok(verifyAction, "verify uses the shared release-tag action");
  assert.equal(verifyAction?.with?.tag, "${{ env.TAG }}");
  assert.equal(
    verifySteps.some((step) => step.uses?.startsWith("actions/setup-node@")),
    false,
    "deploy delegates Node provisioning to the shared action",
  );
  assert.equal(verifySteps[0].uses?.startsWith("actions/checkout@"), true);
  assert.doesNotMatch(JSON.stringify(verifySteps), /npm ci|npm test/, "verify runs no branch code");
  assert.match(JSON.stringify(verifySteps), /persist-credentials.*false/);
  const tagAction = read(".github/actions/validate-release-tag/action.yml");
  const tagActionSteps = tagAction.runs.steps as { uses?: string; with?: Record<string, unknown>; run?: string }[];
  const tagSetup = tagActionSteps.find((step) => step.uses?.startsWith("actions/setup-node@"));
  assert.ok(tagSetup, "the shared tag action provisions Node");
  assert.equal(tagSetup?.with?.["node-version"], 24, "the shared tag action pins Node 24");
  assert.ok(
    tagActionSteps.findIndex((step) => step.uses?.startsWith("actions/setup-node@")) <
      tagActionSteps.findIndex((step) => step.name === "Validate release tag"),
    "Node is provisioned before validation",
  );
  const tagRuns = tagActionSteps.map((s) => s.run ?? "").join("\n");
  assert.match(tagRuns, /\^v\[0-9\]\+/, "tag must be vX.Y.Z");
  assert.match(tagRuns, /does not exist/, "tag must exist");
  assert.match(tagRuns, /merge-base --is-ancestor/, "tag must be on main");
  assert.match(tagRuns, /package\.json/, "tag must match package version");
  assert.doesNotMatch(JSON.stringify(tagAction), /npm ci|npm test/, "tag validation runs no branch code");

  const steps = wf.jobs.deploy.steps as { run?: string; env?: Record<string, string>; uses?: string }[];
  const runs = steps.map((s) => s.run ?? "").join("\n");
  assert.match(runs, /npm test/, "the suite runs before a deploy");
  assert.match(runs, /test:ui/);
  assert.match(runs, /build:web/, "the site is built");
  assert.match(runs, /npm exec -- wrangler deploy/, "the lockfile-pinned Wrangler deploys");
  assert.match(runs, /health-check\.ts/, "the deploy verifies production");
  assert.match(runs, /APP_VERSION/, "the release version is synced to the Worker");
  const deployCheckout = steps.findIndex((s) => s.uses?.startsWith("actions/checkout"));
  const firstCode = steps.findIndex((s) => s.run?.includes("npm ci"));
  assert.ok(deployCheckout >= 0 && deployCheckout < firstCode);
  assert.match(JSON.stringify(steps[deployCheckout]), /persist-credentials.*false/);

  const env = JSON.stringify(steps);
  assert.match(env, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(env, /secrets\.CLOUDFLARE_ACCOUNT_ID/);
  assert.match(env, /secrets\.OPENCODE_API_KEY/, "owner model key is synced from GitHub");
  const buildStep = steps.find((s) => s.run?.includes("build:web"));
  assert.equal(buildStep?.env?.LLM_MODEL, "${{ vars.LLM_MODEL }}", "owner model identity is baked into the browser build");
  const ownerIdx = steps.findIndex((s) => (s as { name?: string }).name === "Sync owner keys to the Worker");
  const deployIdx = steps.findIndex((s) => (s as { name?: string }).name === "Deploy the site");
  assert.ok(ownerIdx >= 0 && ownerIdx < deployIdx, "owner secrets sync before the new bundle deploys");
  assert.doesNotMatch(env, /SERPER_API_KEY/, "Serper is no longer an owner dependency");
  assert.match(env, /secrets\.ADZUNA_APP_ID/, "Adzuna app id is synced to the Worker");
  assert.match(env, /secrets\.ADZUNA_APP_KEY/, "Adzuna app key is synced to the Worker");
  assert.match(runs, /sync_adzuna/);
  assert.match(env, /secrets\.JOOBLE_KEY/, "Jooble key is synced to the Worker");
  assert.match(env, /secrets\.USAJOBS_API_KEY/, "USAJOBS key is synced to the Worker");
  assert.match(env, /secrets\.USAJOBS_USER_AGENT/, "USAJOBS contact user-agent is synced to the Worker");
  assert.match(runs, /sync_usajobs/);
  assert.match(runs, /secret put/, "the Worker secrets are updated by the deploy");
  assert.doesNotMatch(JSON.stringify(wf), /pull_request/, "a fork must never reach the token");
});

test("production monitoring is scheduled, read-only and secret-free", () => {
  const wf = read(".github/workflows/monitor.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.deepEqual(wf.permissions, { contents: "read", actions: "read" });
  const text = JSON.stringify(wf);
  assert.doesNotMatch(text, /secrets\./, "the monitor never reads a secret");
  assert.match(text, /health-check\.ts/);
  assert.match(text, /workflow-health\.ts/, "operational workflow failures alert through the monitor");
  assert.match(text, /github\.token/, "the read-only workflow token reaches the GitHub API");
  const step = (
    wf.jobs.health.steps as { name?: string; if?: string; env?: Record<string, string>; run?: string }[]
  ).find((entry) => entry.name === "Check operational workflow health");
  assert.ok(step, "the workflow-health step exists");
  assert.equal(step?.if, "always()", "a failed production check still runs workflow health");
  assert.equal(step?.env?.GITHUB_TOKEN, "${{ github.token }}");
  const command = (step?.run ?? "").trim().split(/\s+/);
  const scriptIndex = command.findIndex((token) => token.endsWith("workflow-health.ts"));
  assert.ok(scriptIndex >= 0, "workflow-health step invokes workflow-health.ts");
  const watched = watchedWorkflowsFromArgs(command.slice(scriptIndex + 1));
  assert.ok(!watched.includes("monitor"), "the monitor excludes itself from its watched workflows");
  assert.deepEqual(
    watched,
    DEFAULT_WORKFLOWS.filter((name) => name !== "monitor"),
    "monitor checks every other operational workflow",
  );
});

test("workflow health watches every operational workflow name", () => {
  const files = readdirSync(resolve(root, ".github/workflows")).filter((file) => file.endsWith(".yml"));
  const names = files.map((file) => read(resolve(".github/workflows", file)).name as string);
  for (const watched of DEFAULT_WORKFLOWS) {
    assert.ok(names.includes(watched), `watched workflow "${watched}" exists in .github/workflows`);
  }
  const operational = files
    .filter((file) => file !== "test.yml")
    .map((file) => read(resolve(".github/workflows", file)).name as string)
    .sort();
  assert.deepEqual(
    [...DEFAULT_WORKFLOWS].sort(),
    operational,
    "the watched list is exactly the operational workflow files",
  );
  assert.ok(DEFAULT_WORKFLOWS.includes("github-agent"), "monitor also watches the agent workflow");
});

test("github agent isolates model credentials from validation and write-token publication", () => {
  const wf = read(".github/workflows/github-agent.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["schedule", "workflow_dispatch"]);
  const text = JSON.stringify(wf);
  assert.doesNotMatch(text, /pull_request/, "fork code must never reach the model key or write token");
  assert.deepEqual(wf.permissions, { contents: "read" }, "the workflow is read-only by default");
  assert.deepEqual(wf.jobs.detect.permissions, { contents: "read", actions: "read" });
  assert.deepEqual(wf.jobs.agent.permissions, { contents: "read", actions: "read", issues: "read" });
  assert.deepEqual(wf.jobs.validate.permissions, { contents: "read" });
  assert.deepEqual(wf.jobs.publish.permissions, {
    contents: "write",
    actions: "read",
    issues: "write",
    "pull-requests": "write",
  });
  assert.equal(wf.jobs.agent.needs, "detect");
  assert.deepEqual(wf.jobs.validate.needs, "agent");
  assert.deepEqual(wf.jobs.publish.needs, ["agent", "validate"]);
  assert.match(wf.jobs.publish.if, /!cancelled\(\)/, "publish overrides implicit skipped-needs propagation");
  assert.match(wf.jobs.publish.if, /needs\.agent\.result == 'success'/, "publish requires a successful agent job");
  assert.match(
    wf.jobs.publish.if,
    /needs\.agent\.outputs\.changed != 'true' \|\| needs\.validate\.result == 'success'/,
    "publish accepts no-change runs and requires validation success for changes",
  );
  for (const job of ["detect", "agent", "validate", "publish"] as const) {
    const definition = wf.jobs[job];
    assert.match(definition.if, /github\.repository == 'michaelavoyan\/JobJade'/, `${job} is repository-guarded`);
    assert.match(definition.if, /github\.ref == 'refs\/heads\/main'/, `${job} runs only from main`);
    const steps = definition.steps as { uses?: string; with?: Record<string, unknown> }[];
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    assert.ok(checkout, `${job} checks out the repository`);
    assert.equal(checkout?.with?.["persist-credentials"], false, `${job} checkout persists no credentials`);
    const setupNode = steps.find((step) => step.uses?.startsWith("actions/setup-node@"));
    assert.ok(setupNode, `${job} sets up Node`);
    assert.equal(setupNode?.with?.["node-version"], 24, `${job} pins Node 24`);
  }

  const stepList = (job: string) =>
    wf.jobs[job].steps as { name?: string; uses?: string; env?: Record<string, string>; run?: string; with?: Record<string, unknown> }[];
  assert.equal(wf.jobs.detect.outputs.plan, "${{ steps.detect.outputs.plan }}");
  assert.equal(
    stepList("detect").filter((step) => step.name === "Detect failed operational workflows").length,
    1,
    "detection runs once in the detect job",
  );
  const agentSteps = stepList("agent");
  assert.equal(
    agentSteps.some((step) => step.name === "Detect failed operational workflows"),
    false,
    "the agent job consumes the detect job plan instead of rescanning",
  );
  const pickStep = agentSteps.find((step) => step.name === "Pick unhandled failure");
  assert.equal(pickStep?.env?.DETECTED_PLAN, "${{ needs.detect.outputs.plan }}");
  const install = agentSteps.find((step) => step.name === "Install OpenCode CLI");
  assert.ok(install, "OpenCode installs in a secret-free step");
  assert.match(install?.run ?? "", /npm install --global @opencode\/cli@2\.7\.0/);
  assert.doesNotMatch(JSON.stringify(install?.env ?? {}), /OPENCODE_API_KEY|GITHUB_TOKEN|GH_TOKEN/);
  const agentRuns = agentSteps.map((step) => step.run ?? "").join("\n");
  assert.doesNotMatch(agentRuns, /\bnpm (ci|test|run)\b/, "agent job runs no repository dependency/build code");
  assert.doesNotMatch(agentRuns, /\bnpm run\b|\bpnpm\b|\byarn\b/, "agent job runs no repository scripts");

  const agentRun = agentSteps.find((step) => step.name === "Run GithubAgent");
  assert.ok(agentRun, "Run GithubAgent step exists");
  assert.equal(agentRun?.env?.OPENCODE_API_KEY, "${{ secrets.OPENCODE_API_KEY }}");
  assert.equal(agentRun?.env?.LLM_MODEL, "${{ vars.LLM_MODEL }}");
  assert.doesNotMatch(JSON.stringify(agentRun?.env ?? {}), /GITHUB_TOKEN|GH_TOKEN/, "model step never receives a GitHub token");
  assert.match(agentRun?.run ?? "", /opencode run --standalone --archived --auto/);
  assert.match(agentRun?.run ?? "", /--agent github-agent/);
  assert.match(agentRun?.run ?? "", /--model "opencode-go\/\$LLM_MODEL"/);
  assert.doesNotMatch(agentRun?.run ?? "", /npm install|npm test|npm run/, "secret-bearing model step runs no repository code");
  assert.match(agentSteps.find((step) => step.name === "Collect failed run evidence")?.run ?? "", /tail -c 200000/);

  for (const job of ["detect", "agent", "validate", "publish"] as const) {
    for (const step of stepList(job)) {
      const env = JSON.stringify(step.env ?? {});
      if (step.name === "Run GithubAgent") continue;
      assert.doesNotMatch(env, /OPENCODE_API_KEY/, `${job}/${step.name}: only the model step sees the model key`);
    }
  }

  const upload = agentSteps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.ok(upload, "agent uploads the patch artifact");
  assert.match(upload?.uses ?? "", /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.equal(upload?.with?.name, "github-agent-result");
  assert.equal(upload?.with?.["retention-days"], 1);
  assert.match(
    agentSteps.find((step) => step.name === "Prepare result artifact")?.run ?? "",
    /git archive HEAD scripts[\s\S]*check-paths[\s\S]*git diff --cached --binary/,
  );

  for (const job of ["validate", "publish"] as const) {
    const download = stepList(job).find((step) => step.uses?.startsWith("actions/download-artifact@"));
    assert.ok(download, `${job} downloads the patch artifact`);
    assert.match(download?.uses ?? "", /actions\/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093/);
    assert.equal(download?.with?.name, "github-agent-result");
  }
  const validateRun = stepList("validate").map((step) => step.run ?? "").join("\n");
  assert.match(validateRun, /git apply --binary --check/);
  assert.match(validateRun, /--no-renames/);
  assert.match(validateRun, /node \/tmp\/trusted-agent\/scripts\/github-agent\.ts check-paths/);
  assert.match(validateRun, /npm test && npm run test:ui/);
  for (const step of stepList("validate")) {
    assert.doesNotMatch(JSON.stringify(step.env ?? {}), /OPENCODE_API_KEY|GITHUB_TOKEN|GH_TOKEN/);
  }

  const publishRun = stepList("publish").map((step) => step.run ?? "").join("\n");
  assert.match(publishRun, /git apply --binary/);
  assert.match(publishRun, /--no-renames/);
  assert.match(publishRun, /git -c core\.hooksPath=\/dev\/null commit/);
  assert.match(publishRun, /git -c core\.hooksPath=\/dev\/null push/);
  assert.match(publishRun, /gh pr create --draft --base main/);
  assert.match(publishRun, /gh issue create/);
  assert.match(publishRun, /github-agent-run/);
  assert.doesNotMatch(publishRun, /(^|\n)\s*(npm (test|run)|npm install|opencode run)/, "publish runs no model or repository code");
  const issueStep = stepList("publish").find((step) => step.name === "Open diagnosis issue");
  assert.match(issueStep?.run ?? "", /No raw agent log is published here/);
  assert.doesNotMatch(issueStep?.run ?? "", /agent\.log|tail -c/, "diagnosis issues never publish raw agent output");
});

test("a large pull request is reported, never blocked", () => {
  const wf = read(".github/workflows/test.yml");
  const runs = (wf.jobs.size.steps as { run?: string }[]).map((s) => s.run ?? "").join("\n");
  assert.match(runs, /400/, "the guidance is named");
  assert.match(runs, /::warning/, "it warns");
  assert.doesNotMatch(runs, /exit 1/, "and does not fail the build");
});

test("tests can be started by hand", () => {
  const wf = read(".github/workflows/test.yml");
  assert.ok("workflow_dispatch" in wf.on, "a manual run is possible");
});

test("a release validates the tag before branch code and splits write permissions", () => {
  const wf = read(".github/workflows/release.yml");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.deepEqual(wf.jobs.verify.permissions ?? wf.permissions, { contents: "read" });
  assert.deepEqual(wf.jobs.test.permissions ?? wf.permissions, { contents: "read" });
  assert.deepEqual(wf.jobs.publish.permissions, { contents: "write" });
  assert.equal(wf.jobs.test.needs, "verify");
  assert.equal(wf.jobs.publish.needs, "test");
  assert.deepEqual(wf.on.push.tags, ["v*"]);
  assert.equal(wf.on.workflow_dispatch.inputs.tag.required, true, "a failed release can be retried");

  const verifySteps = wf.jobs.verify.steps as { run?: string; uses?: string; with?: Record<string, string> }[];
  const verifyAction = verifySteps.find((step) => step.uses === "./.github/actions/validate-release-tag");
  assert.ok(verifyAction, "release uses the shared release-tag action");
  assert.equal(
    verifySteps.some((step) => step.uses?.startsWith("actions/setup-node@")),
    false,
    "release delegates Node provisioning to the shared action",
  );
  assert.equal(verifySteps[0].uses?.startsWith("actions/checkout@"), true);
  assert.equal(verifyAction?.with?.tag, "${{ env.TAG }}");
  assert.doesNotMatch(JSON.stringify(verifySteps), /npm ci|npm test/, "validation runs no branch code");
  assert.match(JSON.stringify(verifySteps), /persist-credentials.*false/);

  const testSteps = wf.jobs.test.steps as { run?: string }[];
  assert.match(testSteps.map((s) => s.run ?? "").join("\n"), /npm test/);
  assert.match(JSON.stringify(testSteps), /persist-credentials.*false/);

  const publishSteps = wf.jobs.publish.steps as { name?: string; run?: string }[];
  const publishRuns = publishSteps.map((s) => s.run ?? "").join("\n");
  assert.match(publishRuns, /origin\/main:docs\/releases/, "notes are read from main, so a retry can fix them");
  assert.match(publishRuns, /docs\/releases/, "notes come from a committed file");
  assert.match(publishRuns, /missing or empty/, "and their absence fails the release");
  assert.match(JSON.stringify(publishSteps), /persist-credentials.*false/);
});

test("workflows use the lockfile-pinned wrangler instead of npx --yes", () => {
  for (const path of [
    ".github/workflows/deploy.yml",
    ".github/workflows/index.yml",
    ".github/workflows/us-backfill.yml",
    ".github/workflows/ica-backfill.yml",
  ]) {
    const text = readFileSync(resolve(root, path), "utf8");
    assert.doesNotMatch(text, /npx --yes/, path);
    assert.match(text, /npm exec -- wrangler/, path);
  }
});

test("integration is weekly, guarded, and the only secret reader", () => {
  const wf = read(".github/workflows/integration.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["schedule", "workflow_dispatch"], "never triggered by a PR");
  assert.equal(wf.on.schedule[0].cron, "17 5 * * 0", "weekly provider smoke on Sunday");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.jobs.live.if, "github.repository == 'michaelavoyan/JobJade'");
  assert.equal("env" in wf.jobs.live, false, "secrets are per step, not job-wide");

  const steps = JSON.stringify(wf.jobs.live.steps);
  assert.doesNotMatch(steps, /SERPER_API_KEY/);
  assert.match(steps, /secrets\.OPENCODE_API_KEY/);
  assert.match(steps, /vars\.LLM_MODEL/, "the model name is a variable, not a secret");
  assert.doesNotMatch(JSON.stringify(wf), /pull_request/, "a fork must never reach it");
});

test("the market-validation workflow runs one live job per country template", () => {
  const wf = read(".github/workflows/validate-market.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.equal(wf.on.schedule[0].cron, "17 6 * * 0", "weekly after company-index; real tokens are spent");
  assert.equal(wf.on.workflow_dispatch.inputs.market.required, false);
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.jobs.validate.needs, "matrix");
  assert.equal(wf.jobs.validate.strategy["fail-fast"], false);
  assert.equal(
    wf.jobs.validate.strategy.matrix.market,
    "${{ fromJson(needs.matrix.outputs.markets) }}",
  );
  assert.equal(wf.jobs.validate.concurrency.group, "validate-market-${{ matrix.market }}");
  assert.equal(wf.jobs.validate.concurrency["cancel-in-progress"], false);
  assert.equal("env" in wf.jobs.validate, false, "secrets are passed per step, not job-wide");
  const text = JSON.stringify(wf);
  assert.doesNotMatch(text, /pull_request/, "a fork cannot reach the validation secrets");
  assert.doesNotMatch(text, /SERPER_API_KEY/, "Serper is no longer a validation dependency");
  for (const secret of [
    "OPENCODE_API_KEY",
    "ADZUNA_APP_ID",
    "ADZUNA_APP_KEY",
    "JOOBLE_KEY",
    "USAJOBS_API_KEY",
    "USAJOBS_USER_AGENT",
  ]) {
    assert.match(text, new RegExp(`secrets\\.${secret}`), `${secret} is available to validation`);
  }
  assert.match(text, /vars\.LLM_MODEL/);
  assert.match(text, /vars\.INDEX_PUBLIC_KEY/);
  assert.match(text, /validate:market -- --market/);
  assert.match(text, /templates\/market\.\*\.yaml/, "markets are discovered from templates");
  assert.match(text, /out\/validation/, "the report is printed from the artifact directory");
});

test("the company-index workflow runs one matrix job per market and never writes from a PR", () => {
  const wf = read(".github/workflows/index.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.concurrency, undefined, "concurrency is per market job, not workflow-wide");
  assert.ok(wf.jobs.matrix, "a setup job resolves the market matrix");
  assert.equal(wf.jobs.matrix.outputs.matrix, "${{ steps.markets.outputs.matrix }}");
  const setupSteps = wf.jobs.matrix.steps as { id?: string; uses?: string; env?: Record<string, string>; run?: string }[];
  assert.ok(
    setupSteps.some((step) => /actions\/checkout@/.test(step.uses ?? "")),
    "the matrix job checks out the templates before resolving markets",
  );
  const marketsStep = setupSteps.find((step) => step.id === "markets");
  assert.ok(marketsStep, "a setup step resolves the market matrix");
  assert.equal(marketsStep.env?.MARKET_INPUT, "${{ inputs.market }}");
  assert.match(marketsStep.run ?? "", /node scripts\/market-matrix\.ts/);
  assert.doesNotMatch(
    marketsStep.run ?? "",
    /"market":"IL"|"market":"US"/,
    "the workflow does not hardcode market matrix entries",
  );
  const build = wf.jobs.build;
  assert.equal(build.needs, "matrix");
  assert.equal(build.strategy["fail-fast"], false, "one failing market does not cancel the others");
  assert.equal(build.strategy.matrix, "${{ fromJson(needs.matrix.outputs.matrix) }}");
  assert.equal(build.concurrency.group, "company-index-${{ matrix.slug }}");
  assert.equal(build.concurrency["cancel-in-progress"], false);
  const text = JSON.stringify(wf);
  assert.doesNotMatch(text, /pull_request/, "a fork cannot reach the keys");
  assert.match(text, /secrets\.INDEX_SIGNING_KEY/);
  assert.doesNotMatch(text, /SERPER_API_KEY/);
  assert.match(text, /secrets\.OPENCODE_API_KEY/, "segment classification uses the model key");
  assert.match(text, /vars\.LLM_MODEL/);
  assert.match(text, /vars\.INDEX_PUBLIC_KEY/, "build verifies the configured public key");
  assert.equal(wf.on.schedule[0].cron, "17 4 * * 0", "the index refresh is weekly");
  assert.match(text, /aggregation\/\$\{\{ matrix\.slug \}\}\/state\.sqlite/);
  assert.match(text, /AGGREGATION_STATE":"out\/aggregation\/state\.sqlite"/);
  assert.match(text, /Download aggregation state/);
  assert.match(text, /r2 object get/);
  assert.match(text, /Restored aggregation state/);
  assert.match(text, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(text, /Check signing key/);
  assert.match(text, /ready=false/, "missing key skips the build with a warning");
  assert.match(text, /"if":"steps\.signing\.outputs\.ready == 'true'"/, "build and publish are gated");
  assert.match(text, /build:index -- --market/);
  assert.match(text, /r2 object put/);
  assert.match(text, /companies\/\$\{\{ matrix\.slug \}\}\/current\.json/);
  assert.match(text, /jobjade-companies\/companies\/current\.json/, "legacy IL root key stays updated");
  const upload = (build.steps as { name?: string; run?: string }[]).find(
    (step) => step.name === "Publish to R2",
  )?.run ?? "";
  assert.match(
    upload,
    /matrix\.legacy_root.*= "true"/,
    "the legacy root key follows the manifest marker",
  );
  assert.doesNotMatch(upload, /matrix\.market.*= "IL"/, "no hardcoded market code in publish");
});

test("the ICA backfill workflow self-chains windows and serializes with the IL index job", () => {
  const wf = read(".github/workflows/ica-backfill.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["workflow_dispatch"], "the loop replaces the hourly cron");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.jobs.backfill.concurrency.group, "company-index-il", "never races the weekly IL catalog write");
  assert.equal(wf.jobs.backfill.concurrency["cancel-in-progress"], false);
  assert.equal(wf.jobs.backfill["timeout-minutes"], 120);
  assert.equal(wf.jobs["queue-next"].needs, "backfill", "next window queues only after the shared group is released");
  assert.deepEqual(wf.jobs["queue-next"].permissions, { actions: "write" });
  assert.equal(wf.jobs["queue-next"].concurrency, undefined, "queue-next must not hold the catalog group");
  assert.deepEqual(wf.jobs.backfill.outputs, {
    ready: "${{ steps.signing.outputs.ready }}",
    complete: "${{ steps.backfill.outputs.complete }}",
    advanced: "${{ steps.backfill.outputs.advanced }}",
    uploaded: "${{ steps.publish.outputs.uploaded }}",
  });
  const text = JSON.stringify(wf);
  assert.doesNotMatch(text, /pull_request/, "a fork must never reach the backfill secrets");
  assert.match(text, /backfill:ica/);
  assert.match(text, /AGGREGATION_STATE":"out\/aggregation\/state\.sqlite"/);
  assert.match(text, /ICA_BACKFILL_WINDOW":"16000"/);
  assert.match(text, /aggregation\/il\/state\.sqlite/);
  assert.match(text, /companies\/il\/current\.json/);
  assert.match(text, /companies\/current\.json/);
  assert.match(text, /hashFiles\('dist\/index-il\.json'\)/);
  assert.match(text, /needs\.backfill\.outputs\.complete == 'false'/);
  assert.match(text, /needs\.backfill\.outputs\.advanced == 'true'/);
  assert.match(text, /needs\.backfill\.outputs\.uploaded == 'true'/);
  const queueSteps = (wf.jobs["queue-next"].steps as { name?: string; run?: string }[]).map((step) => step.run ?? "").join("\n");
  assert.match(queueSteps, /gh workflow run ica-backfill\.yml --ref main/, "the next window queues after this one releases the group");
  assert.equal(wf.jobs.backfill.steps.some((step: { name?: string }) => /Queue next/.test(step.name ?? "")), false);
  assert.match(text, /secrets\.INDEX_SIGNING_KEY/);
  assert.match(text, /secrets\.OPENCODE_API_KEY/);
  assert.match(text, /vars\.LLM_MODEL/);
  assert.match(text, /secrets\.CLOUDFLARE_API_TOKEN/);
});

test("the US backfill workflow self-chains registry windows and serializes with the US index job", () => {
  const wf = read(".github/workflows/us-backfill.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["workflow_dispatch"], "the loop replaces any cron");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.jobs.backfill.concurrency.group, "company-index-us", "never races the weekly US catalog write");
  assert.equal(wf.jobs.backfill.concurrency["cancel-in-progress"], false);
  assert.equal(wf.jobs.backfill["timeout-minutes"], 120);
  assert.equal(wf.jobs["queue-next"].needs, "backfill", "next window queues only after the shared group is released");
  assert.deepEqual(wf.jobs["queue-next"].permissions, { actions: "write" });
  assert.equal(wf.jobs["queue-next"].concurrency, undefined, "queue-next must not hold the catalog group");
  assert.deepEqual(wf.jobs.backfill.outputs, {
    ready: "${{ steps.signing.outputs.ready }}",
    complete: "${{ steps.backfill.outputs.complete }}",
    advanced: "${{ steps.backfill.outputs.advanced }}",
    uploaded: "${{ steps.publish.outputs.uploaded }}",
  });
  const text = JSON.stringify(wf);
  assert.doesNotMatch(text, /pull_request/, "a fork must never reach the backfill secrets");
  assert.match(text, /backfill:us/);
  assert.match(text, /AGGREGATION_STATE":"out\/aggregation\/state\.sqlite"/);
  assert.match(text, /US_BACKFILL_WINDOW":"16000"/);
  assert.match(text, /aggregation\/us\/state\.sqlite/);
  assert.match(text, /companies\/us\/current\.json/);
  assert.match(text, /hashFiles\('dist\/index-us\.json'\)/);
  assert.match(text, /needs\.backfill\.outputs\.complete == 'false'/);
  assert.match(text, /needs\.backfill\.outputs\.advanced == 'true'/);
  assert.match(text, /needs\.backfill\.outputs\.uploaded == 'true'/);
  const queueSteps = (wf.jobs["queue-next"].steps as { name?: string; run?: string }[]).map((step) => step.run ?? "").join("\n");
  assert.match(queueSteps, /gh workflow run us-backfill\.yml --ref main/);
  assert.equal(wf.jobs.backfill.steps.some((step: { name?: string }) => /Queue next/.test(step.name ?? "")), false);
  assert.match(text, /secrets\.INDEX_SIGNING_KEY/);
  assert.match(text, /secrets\.OPENCODE_API_KEY/);
  assert.match(text, /vars\.LLM_MODEL/);
  assert.match(text, /secrets\.CLOUDFLARE_API_TOKEN/);
});

test("seed health runs daily per market and ATS without secrets", () => {
  const wf = read(".github/workflows/seed-health.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.equal(wf.on.schedule[0].cron, "23 6 * * *", "daily check");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.concurrency.group, "seed-health");
  assert.equal(wf.concurrency["cancel-in-progress"], false);
  assert.equal(wf.jobs.check.strategy["fail-fast"], false);
  assert.deepEqual(wf.jobs.check.strategy.matrix.market, ["IL"]);
  assert.deepEqual(wf.jobs.check.strategy.matrix.ats, ["comeet", "workday", "hibob"]);
  const text = JSON.stringify(wf);
  assert.doesNotMatch(text, /pull_request/, "a fork cannot reach it");
  assert.doesNotMatch(text, /secrets\./, "seed health is read-only and secret-free");
  assert.match(text, /audit:index/);
  assert.match(text, /--verify-seeds/);
  assert.match(text, /--seed-ats/);
  assert.match(text, /--strict-seeds/);
  assert.match(text, /GITHUB_STEP_SUMMARY/, "each matrix job records its health summary");
});
