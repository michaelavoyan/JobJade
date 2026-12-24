import { test } from "node:test";
import assert from "node:assert/strict";
import { HttpError, KeyedScheduler, retryAfterMs } from "../src/engine/concurrency.ts";

function limits(start: number, min = 1, max = start) {
  return { start, min, max };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a key never exceeds its limit, and the global cap holds", async () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ global: 3, limits: { a: limits(2), b: limits(2) } });

  let activeA = 0;
  let activeB = 0;
  let peakA = 0;
  let peakB = 0;
  let peakGlobal = 0;

  const work = async (key: "a" | "b") => {
    if (key === "a") peakA = Math.max(peakA, ++activeA);
    else peakB = Math.max(peakB, ++activeB);
    peakGlobal = Math.max(peakGlobal, activeA + activeB);
    await sleep(5);
    if (key === "a") activeA--;
    else activeB--;
    return key;
  };

  const tasks = Array.from({ length: 20 }, (_, i) => (i % 2 ? "a" : "b") as "a" | "b");
  await scheduler.map(tasks, (key) => key, work);

  assert.ok(peakA <= 2, `a peaked at ${peakA}`);
  assert.ok(peakB <= 2, `b peaked at ${peakB}`);
  assert.ok(peakGlobal <= 3, `global peaked at ${peakGlobal}`);
  assert.ok(peakA > 1 && peakB > 1, "both keys used their own capacity");
});

test("one throttled key does not stop another", async () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ global: 4, limits: { a: limits(2), b: limits(1) } });

  await assert.rejects(
    scheduler.run("a", async () => {
      throw new HttpError(429, "HTTP 429", 15);
    }),
  );

  const statsA = scheduler.stats().find((s) => s.key === "a");
  assert.equal(statsA?.limit, 1, "the throttled key is halved");
  assert.equal(statsA?.throttled, 1);

  const started = Date.now();
  await scheduler.run("b", async () => "ok");
  assert.ok(Date.now() - started < 15, "the other key was not paused");
});

test("a paused key resumes after Retry-After", async () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ limits: { a: limits(2) } });
  const start = Date.now();

  await assert.rejects(
    scheduler.run("a", async () => {
      throw new HttpError(429, "HTTP 429", 20);
    }),
  );
  await scheduler.run("a", async () => "resumed");

  assert.ok(Date.now() - start >= 15, "the queued task waited for the pause");
});

test("map keeps the input order", async () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ limits: { a: limits(4) } });
  const result = await scheduler.map(
    [30, 5, 15],
    () => "a",
    async (ms) => {
      await sleep(ms);
      return ms;
    },
  );
  assert.deepEqual(result, [30, 5, 15]);
});

test("dropping a key rejects only its queued tasks", async () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ limits: { a: limits(1), b: limits(1) } });

  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = scheduler.run("a", async () => {
    await gate;
    return "ran";
  });
  const queued = scheduler.run("a", async () => "queued");
  const other = scheduler.run("b", async () => "other");

  await sleep(5);
  assert.equal(scheduler.dropQueued("a"), 1);
  await assert.rejects(queued, /aborted/);
  assert.equal(await other, "other");
  release();
  assert.equal(await running, "ran");
});

test("Retry-After accepts seconds and HTTP dates", () => {
  assert.equal(retryAfterMs("2"), 2000);
  assert.equal(retryAfterMs(null), undefined);
  const date = new Date(Date.now() + 5000).toUTCString();
  const parsed = retryAfterMs(date) ?? 0;
  assert.ok(parsed > 3000 && parsed <= 5000);
});

test("a Workday host uses the lower workday cap", async () => {
  const scheduler = new KeyedScheduler();
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 10 }, () =>
      scheduler.run("ats:tenant.wd5.myworkdayjobs.com", async () => {
        peak = Math.max(peak, ++active);
        await sleep(5);
        active--;
      }),
    ),
  );

  assert.ok(peak <= 3, `Workday peaked at ${peak}`);
  assert.ok(peak > 0);
});

test("500 mixed tasks respect the global cap", async () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({
    global: 10,
    limits: { a: limits(5), b: limits(5), c: limits(5) },
  });
  let active = 0;
  let peak = 0;

  await scheduler.map(
    Array.from({ length: 500 }, (_, i) => i),
    (i) => (i % 3 === 0 ? "a" : i % 3 === 1 ? "b" : "c"),
    async () => {
      peak = Math.max(peak, ++active);
      await sleep(1);
      active--;
    },
  );

  assert.ok(peak <= 10, `global peaked at ${peak}`);
  assert.ok(peak > 1);
});

test("report adjusts a key without a task, and successes ramp it back", () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ limits: { a: limits(4) } });

  scheduler.report("a", { status: 429, retryAfterMs: 0 });
  assert.equal(scheduler.stats().find((s) => s.key === "a")?.limit, 2);

  for (let i = 0; i < 20; i++) scheduler.report("a", "ok");
  assert.equal(scheduler.stats().find((s) => s.key === "a")?.limit, 4, "ramps to its maximum");
});


test("the model key can ramp past eight, up to the global cap", () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ global: 32, limits: { llm: { start: 4, min: 1, max: 64 } } });
  for (let i = 0; i < 30; i++) scheduler.report("llm", "ok");
  const limit = scheduler.stats().find((s) => s.key === "llm")?.limit ?? 0;
  assert.ok(limit > 8, `llm stopped at ${limit}`);
});

test("a zero global setting removes the fuse; per-key limits still hold", async () => {
  const scheduler = new KeyedScheduler();
  scheduler.configure({ global: 0, limits: { a: limits(5), b: limits(5) } });
  let active = 0;
  let peak = 0;

  await scheduler.map(
    Array.from({ length: 20 }, (_, i) => i),
    (i) => (i % 2 ? "a" : "b"),
    async () => {
      peak = Math.max(peak, ++active);
      await sleep(5);
      active--;
    },
  );

  assert.ok(peak > 5, `the global fuse still capped at ${peak}`);
  assert.ok(peak <= 10, "each key stayed under its own five");
});

test("ATS hosts start at 10 concurrent calls and ramp to 16", () => {
  const scheduler = new KeyedScheduler();
  scheduler.report("ats:example.com", "ok");
  assert.equal(scheduler.stats().find((s) => s.key === "ats:example.com")?.limit, 10);
  for (let i = 0; i < 200; i++) scheduler.report("ats:example.com", "ok");
  assert.equal(scheduler.stats().find((s) => s.key === "ats:example.com")?.limit, 16);
});
