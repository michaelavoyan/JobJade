import { test } from "node:test";
import assert from "node:assert/strict";
import { atsPost } from "../src/engine/ingest/ats-fetch.ts";
import { scheduler } from "../src/engine/concurrency.ts";

test("a queued ATS request does not spend its timeout waiting for a host slot", async (t) => {
  const saved = { proxy: process.env.ATS_PROXY, timeout: process.env.ATS_TIMEOUT_MS };
  delete process.env.ATS_PROXY;
  process.env.ATS_TIMEOUT_MS = "120";
  scheduler.reset();
  scheduler.configure({ limits: { ats: { start: 1, min: 1, max: 1 } } });
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    const signal = init?.signal;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 80);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(signal.reason ?? new Error("aborted"));
        },
        { once: true },
      );
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const results = await Promise.all([
      atsPost("https://api.example.com/jobs", { a: 1 }),
      atsPost("https://api.example.com/jobs", { a: 2 }),
    ]);
    assert.equal(results.length, 2, "the second queued call starts its timeout only after acquiring the slot");
  } finally {
    if (saved.proxy === undefined) delete process.env.ATS_PROXY;
    else process.env.ATS_PROXY = saved.proxy;
    if (saved.timeout === undefined) delete process.env.ATS_TIMEOUT_MS;
    else process.env.ATS_TIMEOUT_MS = saved.timeout;
    scheduler.reset();
    scheduler.configure({ limits: { ats: { start: 4, min: 1, max: 10 } } });
  }
});
