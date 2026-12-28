import { test } from "node:test";
import assert from "node:assert/strict";
import { applyWorkerControl } from "../src/web/worker-control.ts";

test("worker control routes cancels to the matching run or upload only", () => {
  const calls = { runs: 0, uploads: [] as number[] };
  const targets = (activeRunId: number | null) => ({
    activeRunId,
    cancelRun: () => {
      calls.runs += 1;
    },
    abortUpload: (id: number) => {
      calls.uploads.push(id);
    },
  });

  applyWorkerControl({ type: "cancel-run", id: 2 }, targets(1));
  assert.equal(calls.runs, 0, "a closed old stream cannot cancel the current run");
  applyWorkerControl({ type: "cancel-run", id: 1 }, targets(1));
  assert.equal(calls.runs, 1, "the active stream can cancel its own run");
  applyWorkerControl({ type: "cancel-upload", id: 7 }, targets(1));
  assert.equal(calls.runs, 1, "an upload abort never cancels a run");
  assert.deepEqual(calls.uploads, [7], "the upload is still aborted by its own id");
});

test("a completed CV upload removes its abort listener and cannot post a stale cancel", async () => {
  const { installBridge } = await import("../src/web/bridge.ts");
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  type Posted = { type: string; id?: number; url?: string };
  const posted: Posted[] = [];
  const worker: {
    onmessage: ((event: { data: unknown }) => void) | null;
    postMessage: (message: Posted) => void;
  } = {
    onmessage: null,
    postMessage: (message) => {
      posted.push(message);
      if (message.type === "upload") {
        setTimeout(() => {
          worker.onmessage?.({
            data: { type: "response", id: message.id, status: 200, body: { profile: {} } },
          });
        }, 0);
      }
    },
  };
  const controller = new AbortController();
  try {
    installBridge(worker as never);
    const response = await globalThis.fetch("/api/cv?name=cv.pdf", {
      method: "POST",
      body: new File(["# CV"], "cv.pdf", { type: "text/markdown" }),
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const count = posted.length;
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(posted.length, count, "no stale cancel message after upload completion");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.EventSource = realEventSource;
  }
});

test("aborting an in-flight CV upload posts a scoped cancel-upload, not a run cancel", async () => {
  const { installBridge } = await import("../src/web/bridge.ts");
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  type Posted = { type: string; id?: number; url?: string };
  const posted: Posted[] = [];
  let uploadPosted!: () => void;
  const uploadStarted = new Promise<void>((resolve) => {
    uploadPosted = resolve;
  });
  const worker = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: Posted) => {
      posted.push(message);
      if (message.type === "upload") uploadPosted();
    },
  };
  const controller = new AbortController();
  try {
    installBridge(worker as never);
    const pending = globalThis.fetch("/api/cv?name=cv.pdf", {
      method: "POST",
      body: new File(["# CV"], "cv.pdf", { type: "text/markdown" }),
      signal: controller.signal,
    });
    await uploadStarted;
    controller.abort();
    await assert.rejects(pending, (error: Error) => error.name === "AbortError");
    const cancels = posted.filter((message) => message.type.startsWith("cancel"));
    assert.deepEqual(
      cancels.map((message) => message.type),
      ["cancel-upload"],
      "the upload stops itself without cancelling an active run",
    );
    const upload = posted.find((message) => message.type === "upload");
    assert.equal(cancels[0].id, upload?.id);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.EventSource = realEventSource;
  }
});

test("browser event streams send run-scoped cancel-run messages", async () => {
  const { installBridge } = await import("../src/web/bridge.ts");
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  const posted: { type: string; id?: number; url?: string }[] = [];
  const worker = { onmessage: null, postMessage: (message: (typeof posted)[number]) => posted.push(message) };
  try {
    installBridge(worker as never);
    const Source = globalThis.EventSource;
    const stream = new Source("/api/run?action=run") as unknown as {
      stop: () => void;
      close: () => void;
    };
    const run = posted.find((message) => message.type === "run");
    stream.stop();
    stream.close();
    assert.deepEqual(
      posted
        .filter((message) => message.type === "cancel-run")
        .map((message) => message.id),
      [run?.id, run?.id],
    );
  } finally {
    globalThis.fetch = realFetch;
    globalThis.EventSource = realEventSource;
  }
});
