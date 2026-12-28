import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkerControl } from "../src/web/worker-control.ts";

test("worker control keeps the active run through duplicate runs and scopes cancels", () => {
  const control = new WorkerControl();
  let cancels = 0;
  const cancelRun = () => {
    cancels += 1;
  };
  assert.equal(control.beginRun(1), true);
  assert.equal(control.beginRun(2), false, "a duplicate run does not take ownership");
  control.handle({ type: "cancel-run", id: 2 }, cancelRun);
  assert.equal(cancels, 0, "the duplicate stream cannot cancel the active run");
  control.handle({ type: "cancel-run", id: 1 }, cancelRun);
  assert.equal(cancels, 1, "the active stream can cancel its own run");

  control.finishRun(2);
  control.handle({ type: "cancel-run", id: 1 }, cancelRun);
  assert.equal(cancels, 2, "a duplicate finishing does not clear the active run id");
  control.finishRun(1);
  control.handle({ type: "cancel-run", id: 1 }, cancelRun);
  assert.equal(cancels, 2, "a cleared run cannot be cancelled again");
});

test("worker control aborts only the requested live upload and cleans it up", () => {
  const control = new WorkerControl();
  let cancels = 0;
  const cancelRun = () => {
    cancels += 1;
  };
  const live = control.beginUpload(7);
  control.handle({ type: "cancel-upload", id: 7 }, cancelRun);
  assert.equal(live.signal.aborted, true);
  assert.equal(cancels, 0, "upload abort never cancels a run");
  control.finishUpload(7);

  const finished = control.beginUpload(8);
  control.finishUpload(8);
  control.handle({ type: "cancel-upload", id: 8 }, cancelRun);
  assert.equal(finished.signal.aborted, false, "a completed upload ignores late cancels");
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

test("aborting during local file read does not post an upload or cancel", async () => {
  const { installBridge } = await import("../src/web/bridge.ts");
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  const posted: { type: string; id?: number }[] = [];
  const worker = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: { type: string; id?: number }) => {
      posted.push(message);
    },
  };
  let readStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    readStarted = resolve;
  });
  let releaseRead!: (value: ArrayBuffer) => void;
  const readGate = new Promise<ArrayBuffer>((resolve) => {
    releaseRead = resolve;
  });
  class SlowFile extends File {
    override arrayBuffer(): Promise<ArrayBuffer> {
      readStarted();
      return readGate;
    }
  }
  const controller = new AbortController();
  try {
    installBridge(worker as never);
    const pending = globalThis.fetch("/api/cv?name=cv.pdf", {
      method: "POST",
      body: new SlowFile(["# CV"], "cv.pdf", { type: "text/markdown" }),
      signal: controller.signal,
    });
    await started;
    controller.abort();
    await assert.rejects(pending, (error: Error) => error.name === "AbortError");
    releaseRead(new TextEncoder().encode("# CV").buffer as ArrayBuffer);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(posted, [], "nothing reaches the worker after an early abort");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.EventSource = realEventSource;
  }
});

test("an already aborted request never posts its upload", async () => {
  const { installBridge } = await import("../src/web/bridge.ts");
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  const posted: { type: string }[] = [];
  const worker = { onmessage: null, postMessage: (message: { type: string }) => posted.push(message) };
  const controller = new AbortController();
  controller.abort();
  try {
    installBridge(worker as never);
    const pending = globalThis.fetch("/api/cv?name=cv.pdf", {
      method: "POST",
      body: new File(["# CV"], "cv.pdf", { type: "text/markdown" }),
      signal: controller.signal,
    });
    await assert.rejects(pending, (error: Error) => error.name === "AbortError");
    assert.deepEqual(posted, []);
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

test("generic request and import listeners are removed after completion", async () => {
  const { installBridge } = await import("../src/web/bridge.ts");
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  type Posted = { type: string; id?: number };
  const posted: Posted[] = [];
  const worker: {
    onmessage: ((event: { data: unknown }) => void) | null;
    postMessage: (message: Posted) => void;
  } = {
    onmessage: null,
    postMessage: (message) => {
      posted.push(message);
      if (message.type === "request" || message.type === "import") {
        setTimeout(() => {
          worker.onmessage?.({
            data: { type: "response", id: message.id, status: 200, body: {} },
          });
        }, 0);
      }
    },
  };
  const requestController = new AbortController();
  const importController = new AbortController();
  try {
    installBridge(worker as never);
    await globalThis.fetch("/api/state", { signal: requestController.signal });
    await globalThis.fetch("/api/import", {
      method: "POST",
      body: new File(["zip"], "backup.zip", { type: "application/zip" }),
      signal: importController.signal,
    });
    const count = posted.length;
    requestController.abort();
    importController.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(posted.length, count, "completed requests post no stale cancels");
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
