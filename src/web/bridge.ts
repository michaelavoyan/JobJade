/**
 * The UI already speaks to `/api/*` with fetch and EventSource. In the web
 * build those two globals are routed to the worker instead of a server, so the
 * page code does not need to know the difference.
 */

import { CV_SIZE_MB, MAX_CV_BYTES, MAX_IMPORT_BYTES } from "../shared/upload.ts";

interface Pending {
  resolve: (response: { status: number; body: unknown }) => void;
  reject: (error: Error) => void;
}

interface PendingBytes {
  resolve: (value: { bytes: ArrayBuffer; filename: string }) => void;
  reject: (error: Error) => void;
}

type Listener = (event: { data: string }) => void;

const abortError = () => new DOMException("stopped", "AbortError");

/**
 * Settles a pending worker request with the caller's abort signal and removes
 * the listener when the work finishes, so a later timeout cannot fire a stale
 * cancel for completed work.
 */
function abortable<T>(
  signal: AbortSignal | null | undefined,
  onAbort: () => void,
  work: () => Promise<T>,
): Promise<T> {
  if (!signal) return work();
  if (signal.aborted) {
    onAbort();
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    const handle = () => {
      onAbort();
      reject(abortError());
    };
    signal.addEventListener("abort", handle, { once: true });
    work().then(
      (value) => {
        signal.removeEventListener("abort", handle);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", handle);
        reject(error);
      },
    );
  });
}

class WorkerEventSource {
  onerror: (() => void) | null = null;
  private readonly listeners = new Map<string, Listener[]>();
  private readonly id: number;

  constructor(url: string) {
    this.id = nextId();
    sources.set(this.id, this);
    worker.postMessage({ type: "run", id: this.id, url });
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  close(): void {
    sources.delete(this.id);
    worker.postMessage({ type: "cancel-run", id: this.id });
  }

  /**
   * Asks the engine to stop without closing the stream, so the final "done"
   * still arrives and the page can say what state the run ended in.
   */
  stop(): void {
    worker.postMessage({ type: "cancel-run", id: this.id });
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) });
    }
  }

  fail(): void {
    this.onerror?.();
  }
}

let next = 1;
const nextId = () => next++;
const pending = new Map<number, Pending>();
const pendingBytes = new Map<number, PendingBytes>();
const sources = new Map<number, WorkerEventSource>();
let worker: Worker;

export function installBridge(instance: Worker): void {
  worker = instance;

  worker.onmessage = (
    event: MessageEvent<
      | { type: "response"; id: number; status: number; body: unknown }
      | { type: "event"; id: number; event: string; data: unknown }
      | { type: "failed"; id: number; message: string }
      | { type: "bytes"; id: number; bytes: ArrayBuffer; filename: string }
    >,
  ) => {
    const data = event.data;
    if (data.type === "response") {
      pending.get(data.id)?.resolve({ status: data.status, body: data.body });
      pending.delete(data.id);
      return;
    }
    if (data.type === "bytes") {
      pendingBytes.get(data.id)?.resolve(data);
      pendingBytes.delete(data.id);
      return;
    }
    if (data.type === "failed") {
      pending.get(data.id)?.reject(new Error(data.message));
      pending.delete(data.id);
      return;
    }
    sources.get(data.id)?.emit(data.event, data.data);
  };

  const realFetch = globalThis.fetch.bind(globalThis);

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    // The page worker answers local data routes; analytics is a network event
    // for the Cloudflare Worker endpoint, not local browser storage.
    if (!url.startsWith("/api/") || url.startsWith("/api/analytics")) return realFetch(input, init);
    const signal = init?.signal;

    if (url === "/api/export") {
      const id = nextId();
      const response = new Promise<{ bytes: ArrayBuffer; filename: string }>((resolve, reject) => {
        pendingBytes.set(id, { resolve, reject });
      });
      const result = await abortable(
        signal,
        () => {
          response.catch(() => {});
          pendingBytes.get(id)?.reject(abortError());
          pendingBytes.delete(id);
        },
        async () => {
          if (signal?.aborted) throw abortError();
          worker.postMessage({ type: "export", id });
          return response;
        },
      );
      return new Response(result.bytes, {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${result.filename}"`,
        },
      });
    }

    const body = init?.body;
    if (body instanceof File && url === "/api/import") {
      if (body.size > MAX_IMPORT_BYTES) {
        return new Response(JSON.stringify({ error: "that export file is too large" }), {
          status: 413,
          headers: { "content-type": "application/json" },
        });
      }
      const id = nextId();
      const response = new Promise<{ status: number; body: unknown }>((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
      const result = await abortable(
        signal,
        () => {
          response.catch(() => {});
          pending.get(id)?.reject(abortError());
          pending.delete(id);
        },
        async () => {
          const bytes = await body.arrayBuffer();
          if (signal?.aborted) throw abortError();
          worker.postMessage({ type: "import", id, bytes }, []);
          return response;
        },
      );
      return new Response(JSON.stringify(result.body), {
        status: result.status,
        headers: { "content-type": "application/json" },
      });
    }

    if (body instanceof File) {
      if (body.size > MAX_CV_BYTES) {
        return new Response(JSON.stringify({ error: `CV files are limited to ${CV_SIZE_MB} MB` }), {
          status: 413,
          headers: { "content-type": "application/json" },
        });
      }
      const id = nextId();
      let posted = false;
      const response = new Promise<{ status: number; body: unknown }>((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
      const result = await abortable(
        signal,
        () => {
          // Only an upload already sent to the worker needs a remote cancel;
          // aborting while reading the local file must not post it at all.
          if (posted) worker.postMessage({ type: "cancel-upload", id });
          response.catch(() => {});
          pending.get(id)?.reject(abortError());
          pending.delete(id);
        },
        async () => {
          const bytes = await body.arrayBuffer();
          if (signal?.aborted) throw abortError();
          posted = true;
          worker.postMessage({ type: "upload", id, name: body.name, bytes }, []);
          return response;
        },
      );
      return new Response(JSON.stringify(result.body), {
        status: result.status,
        headers: { "content-type": "application/json" },
      });
    }

    const id = nextId();
    const response = new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    const result = await abortable(
      signal,
      () => {
        response.catch(() => {});
        pending.get(id)?.reject(abortError());
        pending.delete(id);
      },
      async () => {
        if (signal?.aborted) throw abortError();
        worker.postMessage({
          type: "request",
          id,
          url,
          method: init?.method ?? "GET",
          body: typeof body === "string" ? JSON.parse(body) : undefined,
        });
        return response;
      },
    );
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  };

  globalThis.EventSource = WorkerEventSource as unknown as typeof EventSource;
}
