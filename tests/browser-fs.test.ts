import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, flushFs } from "../src/web/shims/fs.ts";

test("virtual FS serializes writes and flush waits for IndexedDB commit", async () => {
  const store = new Map<string, unknown>();
  let maxInFlight = 0;
  let inFlight = 0;
  const pending = new Set<ReturnType<typeof setTimeout>>();
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open() {
      const request: Record<string, (...args: never[]) => unknown> = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => false },
          createObjectStore: () => undefined,
          transaction: () => {
            const tx: Record<string, unknown> = {};
            const storeObj = {
              put: (value: unknown, key: string) => store.set(key, value),
              delete: (key: string) => store.delete(key),
            };
            tx.objectStore = () => storeObj;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const timer = setTimeout(() => {
              inFlight -= 1;
              pending.delete(timer);
              (tx.oncomplete as (() => void) | undefined)?.();
            }, 5);
            pending.add(timer);
            return tx;
          },
        };
        (request.result as unknown) = db;
        (request.onupgradeneeded as (() => void) | undefined)?.();
        (request.onsuccess as (() => void) | undefined)?.();
      });
      return request;
    },
  };
  writeFileSync("/config/a.yaml", "one");
  writeFileSync("/config/b.yaml", "two");
  await flushFs();
  assert.equal(readFileSync("/config/a.yaml", "utf8"), "one");
  assert.equal(readFileSync("/config/b.yaml", "utf8"), "two");
  assert.equal(store.get("/config/a.yaml"), "one");
  assert.equal(store.get("/config/b.yaml"), "two");
  assert.equal(maxInFlight, 1, "writes are serialized");
});
