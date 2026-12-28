import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiBackend, type ApiBackendAdapter } from "../engine/api.ts";
import { loadMarket } from "../engine/config.ts";
import { availableMarkets, initConfig } from "../engine/setup.ts";
import { configDir, dbPath, env } from "../engine/util.ts";
import { open, vacuumDatabaseInto, type Db } from "../storage/db.ts";
import { fetchPublishedIndex, publishedIndexFetchOptions } from "../engine/index-sync.ts";

function removeDbFiles(): void {
  const path = dbPath();
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    rmSync(file, { force: true });
  }
}

export interface NodeApiAdapterOptions {
  fetchFn?: typeof fetch;
  indexOrigin?: string;
}

/** Node filesystem adapter for the shared API backend. */
export function nodeApiAdapter(options: NodeApiAdapterOptions = {}): ApiBackendAdapter {
  return {
    exportDatabase(db: Db): Uint8Array {
      const temp = mkdtempSync(join(tmpdir(), "jobjade-export-"));
      try {
        const file = join(temp, "jobs.db");
        vacuumDatabaseInto(db, file);
        return new Uint8Array(readFileSync(file));
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },

    async readDatabase(): Promise<Uint8Array | null> {
      if (!existsSync(dbPath())) return null;
      return new Uint8Array(readFileSync(dbPath()));
    },

    async writeDatabase(bytes: Uint8Array | null): Promise<void> {
      if (bytes === null) {
        removeDbFiles();
        return;
      }
      mkdirSync(configDir(), { recursive: true });
      writeFileSync(dbPath(), bytes);
      rmSync(`${dbPath()}-wal`, { force: true });
      rmSync(`${dbPath()}-shm`, { force: true });
    },

    async flushFs(): Promise<void> {
      // Node filesystem writes are synchronous.
    },

    async reset(): Promise<Db | null> {
      let market = "il";
      try {
        const current = loadMarket().country.toLowerCase();
        if (availableMarkets().includes(current)) market = current;
      } catch {
        // fall back to the default market template
      }
      const dir = configDir();
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      initConfig(dir, market);
      return open();
    },

    async fetchIndex(market: string): Promise<{ payload?: unknown; signature?: unknown } | null> {
      return fetchPublishedIndex(
        market,
        publishedIndexFetchOptions({
          ...(options.indexOrigin !== undefined ? { origin: options.indexOrigin } : {}),
          ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
        }),
      );
    },

    sentry: {
      dsn: env("SENTRY_DSN") ?? "",
      usDsn: env("SENTRY_DSN_US") ?? "",
      release: env("APP_VERSION") ?? "",
    },
    source: "node",
  };
}

export function createNodeBackend(
  initialMarket = "il",
  options: NodeApiAdapterOptions & { indexPublicKey?: string } = {},
): ApiBackend {
  return new ApiBackend({
    adapter: nodeApiAdapter(options),
    initialMarket,
    applyStoredSettings: true,
    ...(options.indexPublicKey !== undefined ? { indexPublicKey: options.indexPublicKey } : {}),
  });
}
