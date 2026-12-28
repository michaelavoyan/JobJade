import "./shims/process.ts";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { setSqlite3 } from "./shims/sqlite.ts";
import { hydrateFs } from "./shims/fs.ts";
import { seedTemplates } from "./templates.ts";
import { APP_VERSION, OWNER_LLM_MODEL, SENTRY_DSN, SENTRY_DSN_US, SETTINGS_ON } from "./build.ts";
import { getActiveMarket } from "../shared/market.ts";
import { captureSentryError, installSentryErrorHandlers } from "../shared/sentry.ts";
import { envObject } from "../engine/util.ts";
import { applyOwnerMode, applySettings, loadSettings } from "../engine/settings.ts";
import { availableMarketOptions, availableMarkets } from "../engine/setup.ts";
import { configDir } from "../engine/util.ts";
import { existsSync } from "./shims/fs.ts";
import {
  countryFromLanguage,
  countryFromTimezone,
  pickAvailableMarket,
} from "../shared/market-detect.ts";
import { pickLaunchedMarket } from "../shared/market-options.ts";
import { Backend } from "./api.ts";
import { applyWorkerControl } from "./worker-control.ts";

type Incoming =
  | { type: "request"; id: number; url: string; method: string; body?: Record<string, unknown> }
  | { type: "upload"; id: number; name: string; bytes: ArrayBuffer }
  | { type: "export"; id: number }
  | { type: "import"; id: number; bytes: ArrayBuffer }
  | { type: "run"; id: number; url: string }
  | { type: "cancel-run"; id: number }
  | { type: "cancel-upload"; id: number };

const SENTRY = {
  dsn: SENTRY_DSN,
  usDsn: SENTRY_DSN_US,
  getMarket: getActiveMarket,
  release: APP_VERSION,
  environment: "production",
};
installSentryErrorHandlers({ ...SENTRY, source: "web-worker" });

const uploads = new Map<number, AbortController>();
let activeRunId: number | null = null;

let ready: Promise<Backend> | null = null;

/**
 * Choose the first-run market from Cloudflare's coarse country header, falling
 * back to the browser language/time zone. Existing configs are never changed.
 */
async function detectInitialMarket(): Promise<string> {
  const available = availableMarkets();
  const options = availableMarketOptions();
  const marketFile = `${configDir()}/market.yaml`;
  if (existsSync(marketFile)) return pickAvailableMarket(null, available, available[0] ?? "");
  let country: string | null = null;
  try {
    const response = await fetch("/api/geo", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (response.ok) {
      const body = (await response.json()) as { country?: unknown };
      if (
        typeof body.country === "string" &&
        /^[A-Za-z]{2}$/.test(body.country) &&
        body.country.toUpperCase() !== "XX"
      ) {
        country = body.country.toUpperCase();
      }
    }
  } catch {
    // Local preview, offline or blocked: use browser hints below.
  }
  if (!country) {
    let timeZone: string | undefined;
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      timeZone = undefined;
    }
    const languages =
      typeof navigator !== "undefined" && navigator.languages?.length
        ? [...navigator.languages]
        : typeof navigator !== "undefined"
          ? [navigator.language]
          : [];
    country = countryFromLanguage(languages) ?? countryFromTimezone(timeZone);
  }
  return pickLaunchedMarket(country, options) ?? available[0] ?? "";
}

function backend(): Promise<Backend> {
  if (!ready) {
    ready = (async () => {
      // Ask the browser not to evict this origin's data under pressure.
      void navigator.storage.persist?.();

      const root = await navigator.storage.getDirectory();
      await root.getDirectoryHandle("config", { create: true });

      const sqlite3 = await sqlite3InitModule();
      setSqlite3(sqlite3);

      await hydrateFs();
      // Allowlisted ATS hosts are fetched through the Worker route; some send
      // no CORS headers and one needs a per-tenant header.
      envObject().ATS_PROXY = "1";
      // Adzuna keys live in Worker secrets; the local web worker calls the
      // narrow /api/adzuna proxy instead of ever holding the keys.
      envObject().ADZUNA_PROXY = "1";
      envObject().JOOBLE_PROXY = "1";
      // Directory sweeps read the public company list configured by each
      // market template; providers are selected from market config.

      seedTemplates();
      applySettings(loadSettings());

      // Owner mode: the engine calls the Worker proxy and never sees a key.
      if (!SETTINGS_ON) applyOwnerMode(OWNER_LLM_MODEL);

      return new Backend(await detectInitialMarket());
    })().catch((error) => {
      // A failed startup (e.g. storage unavailable) must not poison every
      // later request; the next request can retry.
      ready = null;
      throw error;
    });
  }
  return ready;
}

/** Pathname for coarse error context; never throws on malformed input. */
function requestRoute(url: unknown): string | undefined {
  try {
    return new URL(String(url), "https://jobjade.com").pathname;
  } catch {
    return undefined;
  }
}

self.onmessage = async (event: MessageEvent<Incoming>) => {
  const data = event.data;
  try {
    const api = await backend();

    if (data.type === "request") {
      const result = await api.request(data.url, data.method, data.body);
      postMessage({ type: "response", id: data.id, status: result.status, body: result.body });
      return;
    }

    if (data.type === "upload") {
      const controller = new AbortController();
      uploads.set(data.id, controller);
      let result;
      try {
        result = await api.uploadCv(data.name, new Uint8Array(data.bytes), controller.signal);
      } finally {
        uploads.delete(data.id);
      }
      postMessage({ type: "response", id: data.id, status: result.status, body: result.body });
      return;
    }

    if (data.type === "export") {
      const bytes = api.exportBundle();
      postMessage({
        type: "bytes",
        id: data.id,
        bytes: bytes.buffer,
        filename: "jobjade-backup.zip",
      });
      return;
    }

    if (data.type === "import") {
      const result = await api.importBundle(new Uint8Array(data.bytes));
      postMessage({ type: "response", id: data.id, status: result.status, body: result.body });
      return;
    }

    if (data.type === "run") {
      activeRunId = data.id;
      try {
        await api.run(data.url, (kind, payload) => {
          // Events keep flowing after a stop request: the engine still has to
          // send the final "done", and a closed stream ignores it anyway.
          postMessage({ type: "event", id: data.id, event: kind, data: payload });
        });
      } finally {
        if (activeRunId === data.id) activeRunId = null;
      }
      return;
    }

    if (data.type === "cancel-run" || data.type === "cancel-upload") {
      applyWorkerControl(data, {
        activeRunId,
        cancelRun: () => api.cancel(),
        abortUpload: (id) => uploads.get(id)?.abort(),
      });
    }
  } catch (error) {
    // Reporting must not delay or block the UI response.
    void captureSentryError(SENTRY, error, {
      source: "web-worker",
      operation: data.type,
      ...(data.type === "request" ? { route: requestRoute(data.url) } : {}),
      market: getActiveMarket(),
    });
    const message = (error as Error).message;
    if (data.type === "request" || data.type === "upload" || data.type === "import") {
      postMessage({ type: "failed", id: data.id, message });
    } else if (data.type === "run") {
      postMessage({
        type: "event",
        id: data.id,
        event: "done",
        data: { code: 1, summary: null, error: message },
      });
    }
  }
};
