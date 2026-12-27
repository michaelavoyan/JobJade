import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { setConfigDir } from "../src/engine/util.ts";
import { writeFileSync, readFileSync, flushFs } from "../src/web/shims/fs.ts";
import { Backend } from "../src/web/api.ts";

test("browser import restores config when the OPFS database write fails", async () => {
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open() {
      const request: Record<string, (...args: never[]) => unknown> = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => false },
          createObjectStore: () => undefined,
          close: () => undefined,
          transaction: () => {
            const tx: Record<string, unknown> = { objectStore: () => ({ put: () => undefined, delete: () => undefined }) };
            setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 1);
            return tx;
          },
        };
        (request.result as unknown) = db;
        (request.onsuccess as (() => void) | undefined)?.();
      });
      return request;
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "jobjade-import-rollback-"));
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  setConfigDir(dir);
  writeFileSync("/config/profile.yaml", "old profile");
  await flushFs();
  const oldDb = new Uint8Array([9, 9, 9]);
  const opfs = new Map<string, Uint8Array>([["jobs.db", oldDb]]);
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      storage: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async (name: string) => {
              if (name !== "jobs.db") throw Object.assign(new Error("missing"), { name: "NotFoundError" });
              return {
                getFile: async () => ({ arrayBuffer: async () => opfs.get("jobs.db")!.buffer }),
                createWritable: async () => ({
                  write: async () => { throw new Error("disk full"); },
                  close: async () => undefined,
                }),
              };
            },
            removeEntry: async (name: string) => { opfs.delete(name); },
          }),
        }),
      },
    },
  });
  try {
    const zip = zipSync({
      "jobs.db": new Uint8Array([1, 2, 3]),
      "profile.yaml": strToU8("new profile"),
    });
    const fake = { running: false, db: { close() {} } };
    const result = await Backend.prototype.importBundle.call(
      fake as unknown as InstanceType<typeof Backend>,
      zip,
    );
    assert.equal(result.status, 500);
    assert.match((result.body as { error: string }).error, /import failed/);
    assert.equal(readFileSync("/config/profile.yaml", "utf8"), "old profile");
    assert.deepEqual(opfs.get("jobs.db"), oldDb);
  } finally {
    setConfigDir(dir);
    rmSync(dir, { recursive: true, force: true });
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
  }
});
