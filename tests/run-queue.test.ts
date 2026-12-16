import { test } from "node:test";
import assert from "node:assert/strict";
import { BoundedQueue, isRetryable, withRetry } from "../src/engine/run/queue.ts";

test("a queue hands items back in order", async () => {
  const queue = new BoundedQueue<number>(4);
  await queue.push(1);
  await queue.push(2);
  assert.equal(await queue.take(), 1);
  assert.equal(await queue.take(), 2);
});

test("a full queue makes the producer wait", async () => {
  const queue = new BoundedQueue<number>(1);
  await queue.push(1);

  let pushed = false;
  const second = queue.push(2).then((ok) => {
    pushed = true;
    return ok;
  });

  // The second push cannot finish while the queue is full.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(pushed, false);
  assert.equal(queue.size, 1);

  assert.equal(await queue.take(), 1);
  assert.equal(await second, true);
  assert.equal(await queue.take(), 2);
});

test("closing wakes a waiting consumer and a blocked producer", async () => {
  const queue = new BoundedQueue<number>(1);
  const consumer = queue.take();
  queue.close();
  assert.equal(await consumer, undefined);

  const blocked = new BoundedQueue<number>(1);
  await blocked.push(1);
  const waiting = blocked.push(2);
  blocked.close();
  assert.equal(await waiting, false);
});

test("only transient failures are retryable", () => {
  assert.equal(isRetryable({ status: 429 }), true);
  assert.equal(isRetryable({ status: 503 }), true);
  assert.equal(isRetryable(new Error("Failed to fetch")), true);
  assert.equal(isRetryable({ status: 404 }), false);
  assert.equal(isRetryable(new Error("invalid api key")), false);
});

test("a transient failure is retried and can succeed", async () => {
  let calls = 0;
  const value = await withRetry(
    async () => {
      calls++;
      if (calls < 3) throw { status: 429 };
      return "ok";
    },
    { baseMs: 5 },
  );
  assert.equal(value, "ok");
  assert.equal(calls, 3);
});

test("a permanent failure is not retried", async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw { status: 401 };
      },
      { baseMs: 5 },
    ),
    (error) => (error as { status?: number }).status === 401,
  );
  assert.equal(calls, 1);
});

test("a stop during the wait ends the retry", async () => {
  const controller = new AbortController();
  const pending = withRetry(
    async () => {
      throw { status: 429 };
    },
    { baseMs: 500, signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(pending, /abort/i);
});
