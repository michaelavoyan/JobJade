import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { configDir, setConfigDir } from "../src/engine/util.ts";
import { Backend } from "../src/web/api.ts";

function installFakeIndexedDb(): void {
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
}

function installOpfs(opfs: Map<string, Uint8Array>, failClose: () => boolean) {
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      storage: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async (name: string) => {
              if (name !== "jobs.db") throw Object.assign(new Error("missing"), { name: "NotFoundError" });
              return {
                getFile: async () => {
                  const current = opfs.get("jobs.db");
                  if (!current) throw Object.assign(new Error("missing"), { name: "NotFoundError" });
                  return { arrayBuffer: async () => current.buffer };
                },
                createWritable: async () => ({
                  write: async (buffer: ArrayBuffer) => { opfs.set("jobs.db", new Uint8Array(buffer.slice(0))); },
                  close: async () => {
                    if (failClose()) throw new Error("close failed");
                  },
                }),
              };
            },
            removeEntry: async (name: string) => { opfs.delete(name); },
          }),
        }),
      },
    },
  });
  return () => {
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
  };
}

test("browser import restores previous database and config after a late failure", async () => {
  installFakeIndexedDb();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-import-rollback-"));
  const beforeDir = configDir();
  setConfigDir(dir);
  writeFileSync(join(dir, "profile.yaml"), "old profile");
  writeFileSync(join(dir, "settings.json"), '{"provider":"deepseek"}');
  writeFileSync(join(dir, "run-plan.json"), '{"version":1}');
  const oldDb = new Uint8Array([9, 9, 9]);
  const opfs = new Map<string, Uint8Array>([["jobs.db", oldDb]]);
  let failNextClose = true;
  const restoreNavigator = installOpfs(opfs, () => {
    if (!failNextClose) return false;
    failNextClose = false;
    return true;
  });
  try {
    const zip = zipSync({ "jobs.db": new Uint8Array([1, 2, 3]), "profile.yaml": strToU8("new profile") });
    const fake = { running: false, db: { close() {} } };
    const result = await Backend.prototype.importBundle.call(fake as unknown as InstanceType<typeof Backend>, zip);
    assert.equal(result.status, 500);
    assert.match((result.body as { error: string }).error, /existing data kept/);
    assert.equal(readFileSync(join(dir, "profile.yaml"), "utf8"), "old profile");
    assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), '{"provider":"deepseek"}');
    assert.equal(readFileSync(join(dir, "run-plan.json"), "utf8"), '{"version":1}');
    assert.deepEqual(opfs.get("jobs.db"), oldDb, "old DB bytes restored");
    (fake.db as { close?: () => void }).close?.();
  } finally {
    restoreNavigator();
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("browser import removes a newly created database on rollback", async () => {
  installFakeIndexedDb();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-import-rollback-new-"));
  const beforeDir = configDir();
  setConfigDir(dir);
  const opfs = new Map<string, Uint8Array>();
  let failNextClose = true;
  const restoreNavigator = installOpfs(opfs, () => {
    if (!failNextClose) return false;
    failNextClose = false;
    return true;
  });
  try {
    const zip = zipSync({ "jobs.db": new Uint8Array([1, 2, 3]) });
    const fake = { running: false, db: { close() {} } };
    const result = await Backend.prototype.importBundle.call(fake as unknown as InstanceType<typeof Backend>, zip);
    assert.equal(result.status, 500);
    assert.equal(opfs.has("jobs.db"), false, "new database removed");
    (fake.db as { close?: () => void }).close?.();
  } finally {
    restoreNavigator();
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
