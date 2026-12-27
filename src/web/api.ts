import { ApiBackend, type ApiBackendAdapter, type ApiResponse } from "../engine/api.ts";
import type { Db } from "../storage/db.ts";
import { flushFs } from "./shims/fs.ts";
import { clearLocalData } from "./reset.ts";
import { APP_VERSION, SENTRY_DSN, SENTRY_DSN_US } from "./build.ts";

/** Browser/worker transport adapter for the shared API implementation. */
const browserAdapter: ApiBackendAdapter = {
  exportDatabase(db: Db): Uint8Array {
    if (!db.export) throw new Error("browser database export is unavailable");
    return db.export();
  },

  async readDatabase(): Promise<Uint8Array | null> {
    try {
      const root = await navigator.storage.getDirectory();
      const config = await root.getDirectoryHandle("config", { create: true });
      const old = await config.getFileHandle("jobs.db");
      return new Uint8Array(await (await old.getFile()).arrayBuffer());
    } catch (error) {
      if ((error as { name?: string }).name === "NotFoundError") return null;
      throw error;
    }
  },

  async writeDatabase(bytes: Uint8Array | null): Promise<void> {
    const root = await navigator.storage.getDirectory();
    const config = await root.getDirectoryHandle("config", { create: true });
    if (bytes === null) {
      try {
        await config.removeEntry("jobs.db");
      } catch (error) {
        if ((error as { name?: string }).name !== "NotFoundError") throw error;
      }
      return;
    }
    const file = await config.getFileHandle("jobs.db", { create: true });
    const writable = await file.createWritable();
    await writable.write(bytes.slice().buffer as ArrayBuffer);
    await writable.close();
  },

  async flushFs(): Promise<void> {
    await flushFs();
  },

  async reset(): Promise<Db | null> {
    await clearLocalData();
    return null;
  },

  sentry: { dsn: SENTRY_DSN, usDsn: SENTRY_DSN_US, release: APP_VERSION },
  source: "web-worker",
};

/** Browser Backend: the shared API plus the browser storage adapter. */
export class Backend extends ApiBackend {
  constructor(initialMarket = "il") {
    super({ adapter: browserAdapter, initialMarket });
  }

  override async request(
    url: string,
    method: string,
    body: Record<string, unknown> = {},
  ): Promise<ApiResponse> {
    const result = await super.request(url, method, body);
    // The page reloads right after some profile mutations; wait for the
    // IndexedDB mirror so the reload reads the state the response promised.
    await flushFs();
    return result;
  }

  override async uploadCv(
    name: string,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<ApiResponse> {
    const result = await super.uploadCv(name, bytes, signal);
    await flushFs();
    return result;
  }

  override async importBundle(bytes: Uint8Array): Promise<ApiResponse> {
    return super.importBundle(bytes, browserAdapter);
  }
}
