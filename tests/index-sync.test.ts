import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalIndex, type CompanyIndex } from "../src/index/schema.ts";
import { publicKeyFrom, signIndex } from "../src/index/sign.ts";
import { fetchPublishedIndex, syncSignedIndex } from "../src/engine/index-sync.ts";
import { ApiBackend } from "../src/engine/api.ts";
import { nodeApiAdapter } from "../src/server/api-adapter.ts";
import { configDir, setConfigDir } from "../src/engine/util.ts";
import { initConfig } from "../src/engine/setup.ts";
import { recordBoardMiss } from "../src/engine/boards.ts";
import { LLM_PROVIDER_IDS, LLM_PROVIDERS } from "../src/shared/providers.ts";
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
    { boards: 1, reason: "no index public key in this build", code: "no-public-key" },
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
    { boards: 1, reason: "no index", code: "no-index" },
  );
});

test("published index fetch uses the configured origin, timeout and fallback", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const body = { payload: "p", signature: "s" };
  const result = await fetchPublishedIndex("IL", {
    origin: "https://index.example/",
    timeoutMs: 500,
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  });
  assert.deepEqual(result, body);
  assert.equal(seenUrl, "https://index.example/api/companies?market=IL");
  assert.equal(new Headers(seenInit?.headers).get("accept"), "application/json");
  assert.ok(seenInit?.signal instanceof AbortSignal);

  assert.equal(
    await fetchPublishedIndex("IL", {
      origin: "https://index.example",
      fetchFn: (async () => new Response("down", { status: 503 })) as typeof fetch,
    }),
    null,
  );
  assert.equal(
    await fetchPublishedIndex("IL", {
      origin: "https://index.example",
      fetchFn: (async () => {
        throw new Error("offline");
      }) as typeof fetch,
    }),
    null,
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

test("node adapter fetchIndex uses the configured published origin", async () => {
  const body = { payload: "p", signature: "s" };
  let seen = "";
  const adapter = nodeApiAdapter({
    indexOrigin: "https://index.example",
    fetchFn: (async (input: RequestInfo | URL) => {
      seen = String(input);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  });
  assert.deepEqual(await adapter.fetchIndex!("IL"), body);
  assert.equal(seen, "https://index.example/api/companies?market=IL");
});

async function withIndexBody(
  body: unknown,
  run: (origin: string) => Promise<void> | void,
): Promise<void> {
  const server = createServer((req, res) => {
    if ((req.url ?? "").startsWith("/api/companies?market=IL")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
}

async function withPublishedIndex(
  run: (origin: string) => Promise<void> | void,
): Promise<void> {
  const builtAt = new Date(Date.now() - 60_000).toISOString();
  const body = signed(
    index(builtAt, [
      { ats: "smartrecruiters", ident: "cli-new", name: "CLI Co", roles: 2 },
      { ats: "workday", ident: "cli.wd1.myworkdayjobs.com/Site", name: "CLI Workday" },
    ]),
  );
  return withIndexBody(body, run);
}

function disableMarketSources(dir: string): void {
  const marketFile = join(dir, "market.yaml");
  writeFileSync(
    marketFile,
    readFileSync(marketFile, "utf8").replaceAll("enabled: true", "enabled: false"),
    "utf8",
  );
}

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCliWithEnv(
  args: string[],
  dir: string,
  env: Record<string, string | undefined>,
): Promise<CliResult> {
  return new Promise((resolveRun) => {
    const childEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...process.env, ...env })) {
      if (value !== undefined) childEnv[key] = value;
    }
    const child = spawn(process.execPath, ["src/cli.ts", ...args, "--config", dir], {
      cwd: resolve(import.meta.dirname, ".."),
      env: childEnv,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (status) => resolveRun({ status, stdout, stderr }));
  });
}

function runCli(args: string[], dir: string, origin: string): Promise<CliResult> {
  return runCliWithEnv(args, dir, {
    INDEX_PUBLIC_KEY: publicKey,
    PUBLISHED_INDEX_ORIGIN: origin,
    SYNC_PUBLISHED_INDEX: "1",
  });
}

function boardsIn(dir: string): string[] {
  const db = new DatabaseSync(join(dir, "jobs.db"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT ats FROM boards ORDER BY ats").all() as { ats: string }[];
    return rows.map((row) => String(row.ats));
  } finally {
    db.close();
  }
}

test("CLI sync-index imports the published signed index and reports current on repeat", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-cli-sync-"));
  try {
    initConfig(dir, "il");
    await withPublishedIndex(async (origin) => {
      const first = await runCli(["sync-index"], dir, origin);
      assert.equal(first.status, 0, String(first.stderr));
      assert.match(String(first.stdout), /company index: imported 2 boards/);
      assert.deepEqual(boardsIn(dir), ["smartrecruiters", "workday"]);

      const second = await runCli(["sync-index"], dir, origin);
      assert.equal(second.status, 0, String(second.stderr));
      assert.match(String(second.stdout), /company index: already current/);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI collect syncs the published index before collecting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-cli-collect-sync-"));
  try {
    initConfig(dir, "il");
    disableMarketSources(dir);
    await withPublishedIndex(async (origin) => {
      const result = await runCli(["collect"], dir, origin);
      assert.equal(result.status, 0, String(result.stderr));
      assert.match(String(result.stdout), /company index: imported 2 boards/);
      assert.deepEqual(boardsIn(dir), ["smartrecruiters", "workday"]);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI collect skips the published index when disabled by flag or env", async () => {
  for (const [args, env] of [
    [["collect", "--no-index-sync"], {}],
    [["collect"], { SYNC_PUBLISHED_INDEX: "0" }],
  ] as const) {
    const dir = mkdtempSync(join(tmpdir(), "jobjade-cli-nosync-"));
    try {
      initConfig(dir, "il");
      disableMarketSources(dir);
      await withPublishedIndex(async (origin) => {
        const result = await runCliWithEnv(args, dir, {
          INDEX_PUBLIC_KEY: publicKey,
          PUBLISHED_INDEX_ORIGIN: origin,
          ...env,
        });
        assert.equal(result.status, 0, String(result.stderr));
        assert.equal(
          result.stdout.includes("company index"),
          false,
          `sync must not run for ${args.join(" ")} ${JSON.stringify(env)}`,
        );
        assert.deepEqual(boardsIn(dir), []);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("CLI sync-index fails clearly without INDEX_PUBLIC_KEY", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-cli-nokey-"));
  try {
    initConfig(dir, "il");
    const result = await runCliWithEnv(["sync-index"], dir, { INDEX_PUBLIC_KEY: "" });
    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /INDEX_PUBLIC_KEY is not set/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI sync-index fails clearly when the published index is unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-cli-noindex-"));
  try {
    initConfig(dir, "il");
    const result = await runCliWithEnv(["sync-index"], dir, {
      INDEX_PUBLIC_KEY: publicKey,
      PUBLISHED_INDEX_ORIGIN: "http://127.0.0.1:1",
      INDEX_SYNC_TIMEOUT_MS: "1000",
    });
    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /company index unavailable: no index/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI run syncs the published index before starting a run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-cli-run-sync-"));
  try {
    initConfig(dir, "il");
    disableMarketSources(dir);
    await withPublishedIndex(async (origin) => {
      const result = await runCliWithEnv(["run", "--no-company-list"], dir, {
        INDEX_PUBLIC_KEY: publicKey,
        PUBLISHED_INDEX_ORIGIN: origin,
        LLM_PROXY: undefined,
        LLM_MODEL: undefined,
        OPENCODE_API_KEY: undefined,
        ...Object.fromEntries(LLM_PROVIDER_IDS.map((id) => [LLM_PROVIDERS[id].envKey, undefined])),
      });
      assert.match(result.stdout, /company index: imported 2 boards/);
      assert.deepEqual(boardsIn(dir), ["smartrecruiters", "workday"]);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI sync-index fails clearly on a bad signature without writing boards", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-cli-badsig-"));
  try {
    initConfig(dir, "il");
    const builtAt = new Date(Date.now() - 60_000).toISOString();
    const body = {
      payload: canonicalIndex(index(builtAt, [{ ats: "greenhouse", ident: "bad", name: "Bad Co" }])),
      signature: Buffer.from("wrong-signature-bytes").toString("base64"),
    };
    await withIndexBody(body, async (origin) => {
      const result = await runCliWithEnv(["sync-index"], dir, {
        INDEX_PUBLIC_KEY: publicKey,
        PUBLISHED_INDEX_ORIGIN: origin,
      });
      assert.notEqual(result.status, 0);
      assert.match(String(result.stderr), /company index failed: the index signature does not match/);
      assert.deepEqual(boardsIn(dir), []);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
