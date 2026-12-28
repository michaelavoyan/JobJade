import { expect, test, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { API_TIMEOUTS, ApiError, api } from "../../src/ui/api/client.ts";
import { stateFixture } from "./helpers.tsx";

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("a successful read is parsed", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => respond(stateFixture)));
  const state = await api.getState();
  expect(state.profile?.cvFile).toBe("jane-doe.pdf");
});

test("a failed request carries the server's message", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => respond({ error: "no posting for id" }, 404)));
  await expect(api.getState()).rejects.toMatchObject({
    name: "ApiError",
    status: 404,
    message: "no posting for id",
  } satisfies Partial<ApiError>);
});

test("a non-JSON failure still says something useful", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("gateway down", { status: 502 })),
  );
  await expect(api.getState()).rejects.toThrow("gateway down");
});

test("malformed API payloads fail with a typed handled error instead of corrupt data", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => respond({ ...stateFixture, profile: { name: 5 } })),
  );
  await expect(api.getState()).rejects.toMatchObject({
    name: "ApiError",
    kind: "invalid-payload",
    status: 200,
    message: "invalid profile response",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => respond({ jobs: [{ id: "x" }], total: 1, postings: 1 })),
  );
  await expect(api.getJobs()).rejects.toMatchObject({
    name: "ApiError",
    kind: "invalid-payload",
    message: "invalid jobs response",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => respond({ provider: "other", model: null, hasLlmKey: false })),
  );
  await expect(api.getSettings()).rejects.toMatchObject({
    name: "ApiError",
    kind: "invalid-payload",
    message: "invalid settings response",
  });

  vi.stubGlobal("fetch", vi.fn(async () => new Response("not json", { status: 200 })));
  await expect(api.getState()).rejects.toMatchObject({
    name: "ApiError",
    kind: "invalid-json",
    status: 200,
    message: "invalid JSON response",
  });
});

test("API methods forward AbortSignals, including upload, export and import", async () => {
  const signals: AbortSignal[] = [];
  let reply: () => Response = () => respond(stateFixture);
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    signals.push(init?.signal as AbortSignal);
    return reply();
  });
  vi.stubGlobal("fetch", fetchMock);
  const controller = new AbortController();

  await api.getState(controller.signal);
  reply = () => respond({ jobs: [], total: 0, postings: 0 });
  await api.getJobs({ min: 50 }, controller.signal);
  reply = () => new Response(new Blob(["zip"]), { status: 200 });
  await api.exportData(controller.signal);
  reply = () => respond({ ok: true });
  await api.importData(new File(["zip"], "backup.zip"), controller.signal);
  reply = () =>
    respond({
      profile: {
        name: "Jane",
        headline: "",
        years: 1,
        managementYears: 0,
        domains: [],
        stack: [],
      },
      characters: 10,
    });
  await api.uploadCv(new File(["cv"], "cv.pdf"), controller.signal);

  expect(signals).toHaveLength(5);
  for (const signal of signals) expect(signal.aborted).toBe(false);
  controller.abort();
  for (const signal of signals) expect(signal.aborted).toBe(true);
});

test("the transport applies the shared timeout policy to reads and analytics", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal("fetch", vi.fn(async () => respond(stateFixture)));
  try {
    await api.getState();
    expect(timeout).toHaveBeenLastCalledWith(API_TIMEOUTS.request);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => respond({ boards: 2, updated: true, added: 2 })),
    );
    await api.syncCompanies();
    expect(timeout).toHaveBeenLastCalledWith(API_TIMEOUTS.sync);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    await api.sendAnalytics({ event: "app_open", locale: "en", mode: "byok" });
    expect(timeout).toHaveBeenLastCalledWith(API_TIMEOUTS.analytics);
    expect(API_TIMEOUTS.upload).toBeGreaterThan(API_TIMEOUTS.analytics);
  } finally {
    timeout.mockRestore();
  }
});

test("aborting a query on unmount aborts its fetch", async () => {
  let seen: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        seen?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    }),
  );

  function StateReader() {
    useQuery({ queryKey: ["state"], queryFn: ({ signal }) => api.getState(signal) });
    return null;
  }

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <StateReader />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(seen).toBeTruthy());
  expect(seen?.aborted).toBe(false);
  view.unmount();
  await waitFor(() => expect(seen?.aborted).toBe(true));
});

test("analytics goes through the client with keepalive and a timeout signal", async () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  await api.sendAnalytics({ event: "app_open", locale: "en", mode: "byok", result: "ok" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/analytics");
  expect(init.method).toBe("POST");
  expect(init.keepalive).toBe(true);
  expect(init.headers).toEqual({ "content-type": "application/json" });
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(String(init.body))).toMatchObject({ event: "app_open" });

  fetchMock.mockRejectedValueOnce(new Error("offline"));
  await expect(api.sendAnalytics({ event: "app_open", locale: "en", mode: "byok" })).resolves.toBeUndefined();
});
