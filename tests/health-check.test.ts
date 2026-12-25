import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "..", "scripts", "health-check.ts");

function runCheck(
  releases: () => string,
  env: Record<string, string>,
  builtAt: () => string = () => new Date().toISOString(),
): Promise<{ code: number | null; stdout: string; stderr: string; healthCalls: number }> {
  return new Promise((resolvePromise, reject) => {
    let healthCalls = 0;
    const server = createServer((req, res) => {
      const path = (req.url ?? "").split("?")[0];
      if (path === "/") {
        res.writeHead(200, {
          "content-type": "text/html",
          "x-robots-tag": "noindex, nofollow",
          "cross-origin-opener-policy": "same-origin",
          "cross-origin-embedder-policy": "require-corp",
        });
        res.end('<div id="root">app</div>');
        return;
      }
      if (path === "/api/health") {
        healthCalls++;
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: true, release: releases() }));
        return;
      }
      if (path === "/api/companies") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            payload: JSON.stringify({
              market: "IL",
              builtAt: builtAt(),
              boards: [{ ats: "lever", ident: "acme", name: "Acme" }],
            }),
            signature: "stub",
          }),
        );
        return;
      }
      if (path === "/api/analytics") {
        res.writeHead(405, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("no server address"));
        return;
      }
      const child = spawn(process.execPath, [SCRIPT], {
        env: {
          ...process.env,
          HEALTH_URL: `http://127.0.0.1:${address.port}`,
          HEALTH_RELEASE_RETRY_MS: "10",
          HEALTH_RELEASE_ATTEMPTS: "5",
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += String(chunk)));
      child.stderr.on("data", (chunk) => (stderr += String(chunk)));
      child.on("close", (code) => {
        server.close();
        resolvePromise({ code, stdout, stderr, healthCalls });
      });
      child.on("error", (error) => {
        server.close();
        reject(error);
      });
    });
  });
}

test("health-check waits for the released version to propagate after deploy", async () => {
  let calls = 0;
  const result = await runCheck(
    () => {
      calls++;
      return calls <= 2 ? "0.9.52" : "0.9.53";
    },
    { EXPECTED_RELEASE: "0.9.53" },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.healthCalls, 3, "the mismatched release is retried until it matches");
  assert.match(result.stdout, /ok health: .*release=0\.9\.53 expected=0\.9\.53/);
});

test("health-check still fails when the expected release never appears", async () => {
  const result = await runCheck(() => "0.9.52", { EXPECTED_RELEASE: "0.9.53" });
  assert.equal(result.code, 1);
  assert.equal(result.healthCalls, 5, "the retry budget is bounded");
  assert.match(result.stderr, /health check failed/);
});


test("health-check allows a weekly index up to eight days old and fails past it", async () => {
  const sevenDays = new Date(Date.now() - 7 * 24 * 3_600_000).toISOString();
  const freshEnough = await runCheck(() => "0.9.53", {}, () => sevenDays);
  assert.equal(freshEnough.code, 0, freshEnough.stderr);
  assert.match(freshEnough.stdout, /ok company-index-IL: .*ageHours=/);

  const nineDays = new Date(Date.now() - 9 * 24 * 3_600_000).toISOString();
  const stale = await runCheck(() => "0.9.53", {}, () => nineDays);
  assert.equal(stale.code, 1);
  assert.match(stale.stderr, /company-index-IL/);
});
