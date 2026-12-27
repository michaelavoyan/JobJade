import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, flushFs, closeFs } from "../src/web/shims/fs.ts";

test("flushFs reports a failed IndexedDB transaction and recovers on the next flush", async () => {
  let failNext = true;
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open() {
      const request: Record<string, (...args: never[]) => unknown> = {};
      queueMicrotask(() => {
        const tx = () => {
          const txObj: Record<string, unknown> = {};
          txObj.objectStore = () => ({ put: () => undefined, delete: () => undefined });
          setTimeout(() => {
            if (failNext) {
              failNext = false;
              txObj.error = new Error("write failed");
              (txObj.onabort as (() => void) | undefined)?.();
            } else {
              (txObj.oncomplete as (() => void) | undefined)?.();
            }
          }, 2);
          return txObj;
        };
        request.result = {
          objectStoreNames: { contains: () => false },
          createObjectStore: () => undefined,
          close: () => undefined,
          transaction: tx,
        };
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
  writeFileSync("/config/a.yaml", "first");
  await assert.rejects(() => flushFs());
  writeFileSync("/config/a.yaml", "second");
  await flushFs();
  closeFs();
});
