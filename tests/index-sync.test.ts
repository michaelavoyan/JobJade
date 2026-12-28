import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalIndex, type CompanyIndex } from "../src/index/schema.ts";
import { publicKeyFrom, signIndex } from "../src/index/sign.ts";
import { syncSignedIndex } from "../src/engine/index-sync.ts";
import { ApiBackend } from "../src/engine/api.ts";
import { nodeApiAdapter } from "../src/server/api-adapter.ts";
import { configDir, setConfigDir } from "../src/engine/util.ts";
import { recordBoardMiss } from "../src/engine/boards.ts";
import { getMeta, listBoards, open, upsertBoards } from "../src/storage/db.ts";

const { privateKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const publicKey = publicKeyFrom(pem);

function signed(index: CompanyIndex): { payload: string; signature: string } {
  return { payload: canonicalIndex(index), signature: signIndex(index, pem) };
}

function index(builtAt: string, boards: CompanyIndex["boards"]): CompanyIndex {
  return { version: 2, builtAt, market: "IL", boards };
}

function indexFor(market: string, builtAt: string, boards: CompanyIndex["boards"]): CompanyIndex {
  return { version: 2, builtAt, market, boards };
}

test("signed index sync imports missing boards, updates metadata and stays idempotent", async () => {
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "lever", ident: "retired", name: "Old Name", openRoles: 2 },
    { ats: "greenhouse", ident: "existing", name: "Existing", openRoles: 3 },
  ]);
  for (let i = 0; i < 14; i++) recordBoardMiss(db, "lever", "retired");
  const builtAt = new Date(Date.now() - 60_000).toISOString();
  const snapshot = index(builtAt, [
    { ats: "lever", ident: "retired", name: "Retired Corp", roles: 9, segments: ["tech"] },
    { ats: "greenhouse", ident: "existing", name: "Existing Corp", roles: 10 },
    { ats: "smartrecruiters", ident: "new", name: "New Co", roles: 4 },
    { ats: "workday", ident: "new.wd1.myworkdayjobs.com/Site", name: "New Workday", roles: 1 },
  ]);
  const body = signed(snapshot);
  const result = await syncSignedIndex(db, {
    market: "IL",
    publicKey,
    fetchIndex: async () => body,
    now: Date.parse(builtAt) + 1000,
  });
  assert.deepEqual(result, {
    boards: 3,
    builtAt,
    updated: true,
    added: 2,
  });
  assert.equal(listBoards(db, false).length, 4);
  assert.equal(listBoards(db, false).find((b) => b.ident === "retired")?.enabled, false);
  assert.equal(listBoards(db, false).find((b) => b.ident === "existing")?.name, "Existing Corp");
  assert.equal(listBoards(db, false).find((b) => b.ident === "new")?.openRoles, 4);
  assert.equal(listBoards(db, false).find((b) => b.ident === "existing")?.openRoles, 10);
  assert.equal(getMeta(db, "index.IL.at"), builtAt);

  const repeat = await syncSignedIndex(db, {
    market: "IL",
    publicKey,
    fetchIndex: async () => body,
    now: Date.parse(builtAt) + 2000,
  });
  assert.deepEqual(repeat, { boards: 3, builtAt, updated: false, added: 0 });
  assert.deepEqual(
    (db.prepare("SELECT key FROM meta WHERE key LIKE 'index.%' ORDER BY key").all() as { key: string }[]).map(
      (row) => row.key,
    ),
    ["index.IL.at"],
    "a same-snapshot sync is a read-only no-op",
  );

  const newerBuilt = new Date(Date.parse(builtAt) + 5000).toISOString();
  const newer = signed(
    index(newerBuilt, [
      { ats: "smartrecruiters", ident: "new", name: "New Co", roles: 4 },
      { ats: "workday", ident: "new.wd1.myworkdayjobs.com/Site", name: "New Workday", roles: 1 },
      { ats: "comeet", ident: "72.006", name: "Comeet Co", roles: 2 },
    ]),
  );
  const updated = await syncSignedIndex(db, {
    market: "IL",
    publicKey,
    fetchIndex: async () => newer,
    now: Date.parse(newerBuilt) + 1000,
  });
  assert.deepEqual(updated, { boards: 4, builtAt: newerBuilt, updated: true, added: 1 });
  assert.equal(listBoards(db).find((b) => b.ident === "72.006")?.enabled, true);
});

test("signed index sync tracks markets separately and ignores older snapshots", async () => {
  const db = open(":memory:");
  const builtAt = new Date(Date.now() - 60_000).toISOString();
  const il = signed(
    indexFor("IL", builtAt, [{ ats: "lever", ident: "il-co", name: "IL Co", roles: 2 }]),
  );
  const us = signed(
    indexFor("US", builtAt, [{ ats: "greenhouse", ident: "us-co", name: "US Co", roles: 3 }]),
  );
  assert.deepEqual(
    await syncSignedIndex(db, {
      market: "IL",
      publicKey,
      fetchIndex: async () => il,
      now: Date.parse(builtAt) + 1000,
    }),
    { boards: 1, builtAt, updated: true, added: 1 },
  );
  assert.deepEqual(
    await syncSignedIndex(db, {
      market: "us",
      publicKey,
      fetchIndex: async () => us,
      now: Date.parse(builtAt) + 2000,
    }),
    { boards: 2, builtAt, updated: true, added: 1 },
  );
  assert.equal(getMeta(db, "index.IL.at"), builtAt);
  assert.equal(getMeta(db, "index.US.at"), builtAt);

  const olderBuilt = new Date(Date.parse(builtAt) - 60_000).toISOString();
  const older = signed(
    indexFor("IL", olderBuilt, [
      { ats: "lever", ident: "il-co", name: "Old IL Co", roles: 1 },
      { ats: "comeet", ident: "old", name: "Old Co", roles: 1 },
    ]),
  );
  assert.deepEqual(
    await syncSignedIndex(db, {
      market: "IL",
      publicKey,
      fetchIndex: async () => older,
      now: Date.parse(builtAt) + 3000,
    }),
    { boards: 2, builtAt: olderBuilt, updated: false, added: 0 },
  );
  assert.equal(getMeta(db, "index.IL.at"), builtAt);
  assert.equal(listBoards(db, false).some((board) => board.ident === "old"), false);
  assert.equal(listBoards(db, false).find((board) => board.ident === "il-co")?.name, "IL Co");
});

test("signed index sync fails closed on bad signatures and reports missing index", async () => {
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "lever", ident: "existing", name: "Existing", openRoles: 2 }]);
  const builtAt = new Date(Date.now() - 60_000).toISOString();
  const snapshot = index(builtAt, [{ ats: "smartrecruiters", ident: "new", name: "New" }]);
  const body = signed(snapshot);
  let fetchedWithoutKey = false;
  assert.deepEqual(
    await syncSignedIndex(db, {
      market: "IL",
      publicKey: "",
      fetchIndex: async () => {
        fetchedWithoutKey = true;
        return body;
      },
    }),
    { boards: 1, reason: "no index public key in this build" },
  );
  assert.equal(fetchedWithoutKey, false, "missing key fails closed before fetching");
  await assert.rejects(
    syncSignedIndex(db, {
      market: "IL",
      publicKey: publicKeyFrom(generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString()),
      fetchIndex: async () => body,
    }),
    /signature/i,
  );
  assert.equal(listBoards(db, false).length, 1);
  assert.deepEqual(
    await syncSignedIndex(db, {
      market: "IL",
      publicKey,
      fetchIndex: async () => null,
    }),
    { boards: 1, reason: "no index" },
  );
});

test("API sync route verifies and merges the signed index into an existing directory", async () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-index-sync-"));
  try {
    setConfigDir(dir);
    const builtAt = new Date(Date.now() - 60_000).toISOString();
    const snapshot = index(builtAt, [
      { ats: "smartrecruiters", ident: "route-new", name: "Route Co", roles: 3 },
      { ats: "workday", ident: "route.wd1.myworkdayjobs.com/Site", name: "Route Workday" },
    ]);
    const body = signed(snapshot);
    const adapter = {
      ...nodeApiAdapter(),
      fetchIndex: async () => body,
    };
    const backend = new ApiBackend({ adapter, indexPublicKey: publicKey });
    try {
      upsertBoards(backend.db, [{ ats: "lever", ident: "old", name: "Old Co", openRoles: 4 }]);
      const first = await backend.request("/api/companies/sync", "POST", {});
      assert.equal(first.status, 200);
      assert.deepEqual(first.body, { boards: 3, builtAt, updated: true, added: 2 });
      assert.equal(listBoards(backend.db).length, 3);
      assert.equal(listBoards(backend.db).find((board) => board.ident === "route-new")?.openRoles, 3);
      const second = await backend.request("/api/companies/sync", "POST", {});
      assert.deepEqual(second.body, { boards: 3, builtAt, updated: false, added: 0 });
    } finally {
      backend.db.close();
    }
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("API sync route falls back to the relative published endpoint with a timeout", async () => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-index-relative-"));
  const realFetch = globalThis.fetch;
  try {
    setConfigDir(dir);
    const builtAt = new Date(Date.now() - 60_000).toISOString();
    const body = signed(
      index(builtAt, [{ ats: "smartrecruiters", ident: "relative", name: "Relative Co", roles: 1 }]),
    );
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const adapter = { ...nodeApiAdapter(), fetchIndex: undefined };
    const backend = new ApiBackend({ adapter, indexPublicKey: publicKey });
    try {
      const result = await backend.request("/api/companies/sync", "POST", {});
      assert.deepEqual(result.body, { boards: 1, builtAt, updated: true, added: 1 });
      assert.equal(seenUrl, "/api/companies?market=IL");
      assert.ok(seenInit?.signal instanceof AbortSignal);
      assert.equal(listBoards(backend.db).find((board) => board.ident === "relative")?.openRoles, 1);
    } finally {
      backend.db.close();
    }
  } finally {
    globalThis.fetch = realFetch;
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});
