import { expect, test, vi } from "vitest";
import type { RunSummary } from "../../src/shared/api.ts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient, stateFixture } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

class FakeEventSource {
  static last: FakeEventSource | null = null;
  static all: FakeEventSource[] = [];
  listeners: Record<string, ((event: { data: string }) => void)[]> = {};
  onerror: (() => void) | null = null;
  readonly url: string;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
    FakeEventSource.all.push(this);
  }

  addEventListener(type: string, listener: (event: { data: string }) => void) {
    (this.listeners[type] ??= []).push(listener);
  }

  stopped = false;

  close() {
    this.closed = true;
  }

  stop() {
    this.stopped = true;
  }

  emit(type: string, payload: unknown) {
    this.emitRaw(type, JSON.stringify(payload));
  }

  emitRaw(type: string, data: string) {
    for (const listener of this.listeners[type] ?? []) {
      listener({ data });
    }
  }

  fail() {
    this.onerror?.();
  }
}

function summary(partial: Partial<RunSummary>): RunSummary {
  return {
    collected: null,
    inserted: null,
    evaluated: null,
    eligible: null,
    scored: null,
    matches: null,
    found: null,
    stored: null,
    added: null,
    matchedRoles: null,
    errors: null,
    failure: null,
    ...partial,
  };
}

function installStreams() {
  FakeEventSource.last = null;
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
}

test("before a CV the drop zone is the only action", async () => {
  fakeServer({
    state: {
      profile: null,
      profileError: "no profile yet",
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  const { container } = renderWithClient(<App />);

  expect(await screen.findByRole("heading", { name: "From CV to a short list" })).toBeTruthy();
  expect(container.querySelectorAll(".guide-inline .guide-steps > li").length).toBe(4);
  expect(container.querySelectorAll(".guide-inline .guide-flow-step").length).toBe(4);
  expect(screen.getByText("Add your CV.")).toBeTruthy();
  expect(screen.getByText("Choose where you want to work.")).toBeTruthy();
  expect(screen.getByText("Find companies.")).toBeTruthy();
  expect(screen.getByText("Search, score and choose.")).toBeTruthy();
  expect(screen.getByText(/directory updated every night.*usually starts right away/)).toBeTruthy();
  expect(screen.getByText(/Scores are suggestions, not guarantees/)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(/Nothing leaves this browser except/)).toBeNull();
  expect(screen.queryByText(/15–20 minutes/)).toBeNull();
  // The platform names and directory internals are not shown in the setup steps.
  expect(screen.queryByText(/Checked:/)).toBeNull();
  expect(screen.queryByText(/Ashby, Comeet, Greenhouse/)).toBeNull();
  expect(screen.getByText("Drop your CV here, or click to choose")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Find jobs/ })).toBeNull();
  // Nothing to decide yet: the country and the interests come from the CV.
  expect(screen.queryByRole("heading", { name: "Where" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Also open to" })).toBeNull();
});

test("before a CV the match pane promises matches, not a button that cannot be pressed", async () => {
  fakeServer({
    state: {
      profile: null,
      profileError: "no profile yet",
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  renderWithClient(<App />);

  expect(await screen.findByText(/Filters unlock once jobs are found/)).toBeTruthy();
  expect(screen.queryByText(/press Find jobs/)).toBeNull();
});

test("a follow run reports what the continuing sweep found", async () => {
  fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />, { debug: false });
  await screen.findByText(/CV: jane-doe.pdf/);

  fireEvent.click(screen.getByRole("button", { name: "Start setup and search" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=scan"));
  const scan = FakeEventSource.last!;
  scan.emit("progress", { stage: "directory", done: 30, total: 200, found: 12 });
  fireEvent.click(
    await screen.findByRole("button", { name: "Search the 12 companies found so far" }),
  );
  scan.emit("done", { code: 1, summary: null, error: "cancelled" });
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=follow"));

  FakeEventSource.last!.emit("done", {
    code: 0,
    summary: summary({ added: 11, collected: 130, scored: 40, sources: null, seconds: 723 }),
  });

  expect(
    await screen.findByText("Found 11 more companies · 130 postings · 40 scored. Took 12m 3s."),
  ).toBeTruthy();
});

test("the directory line is hidden while a run is working", async () => {
  fakeServer({
    state: {
      boards: 14,
      lastScan: "2026-12-14T08:00:00.000Z",
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />, { debug: false });
  expect(await screen.findByText(/14 companies in the directory/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  expect(screen.queryByText(/14 companies in the directory/)).toBeNull();

  FakeEventSource.last!.emit("stage", { name: "existing" });
  expect(await screen.findByText("Reading the companies' job boards…")).toBeTruthy();
  // The inline status has no timer; the panel carries it.
  const status = document.querySelector("#searchStatus")?.textContent ?? "";
  expect(status).toBe("Reading the companies' job boards…");
  expect(document.querySelector(".run-progress .note")?.textContent).toMatch(/· \d+s/);

  FakeEventSource.last!.emit("done", { code: 0, summary: summary({ collected: 1, scored: 1 }) });
  expect(await screen.findByText(/14 companies in the directory/)).toBeTruthy();
});

test("batch events feed the panel and refresh the list without polling", async () => {
  const server = fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  fireEvent.click(screen.getByRole("button", { name: "Start setup and search" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=scan"));

  const source = FakeEventSource.last!;
  const reads = () => server.calls.filter((call) => call.url.includes("/api/jobs")).length;
  const before = reads();
  source.emit("batch", { companies: 10, postings: 25, scored: 0 });
  source.emit("batch", { companies: 0, postings: 0, scored: 8 });

  expect(
    await screen.findByText(/10 companies · 25 postings · 8 scored/),
  ).toBeTruthy();
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
});

test("a run shows a plain progress sentence for the scoring stage", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />, { debug: false });
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  const source = FakeEventSource.last!;
  source.emit("stage", { name: "score" });
  expect(await screen.findByText("Scoring postings against your CV…")).toBeTruthy();
  expect(document.querySelector("#searchStatus")?.textContent).toBe(
    "Scoring postings against your CV…",
  );
  expect(document.querySelector(".run-progress .note")?.textContent).toMatch(/· \d+s/);

  expect(screen.getByText("Scoring matches against your CV")).toBeTruthy();
  source.emit("progress", { stage: "score", done: 800, total: 3163 });
  expect(
    (await screen.findAllByText("Scoring postings — 800 of 3,163 checked")).length,
  ).toBeGreaterThan(0);
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  expect(document.querySelector("#searchStatus")?.textContent).toBe(
    "Scoring postings — 800 of 3,163 checked",
  );

  // A new stage clears the previous stage's count instead of showing it stale.
  source.emit("stage", { name: "prepare" });
  expect(
    await screen.findByText("Preparing scoring for the companies found…"),
  ).toBeTruthy();
  expect(document.querySelector("#searchStatus")?.textContent).toBe(
    "Preparing scoring for the companies found…",
  );
});

test("the directory line shows collection freshness and work left for the next search", async () => {
  fakeServer({
    state: {
      boards: 12,
      lastScan: null,
      lastCollectionAt: "2026-12-20T10:00:00.000Z",
      staleBoards: 4,
      neverCollected: 3,
      failedBoards: 1,
      dueBoards: 2,
      stats: { jobs: 10, active: 10, scored: 10, decisions: 0, rejects: 0 },
    },
  });
  renderWithClient(<App />, { debug: false });
  expect(await screen.findByText(/12 companies in the directory/)).toBeTruthy();
  expect(screen.getByText(/2 to check on the next search/)).toBeTruthy();
  expect(screen.queryByText(/7 to check on the next search/)).toBeNull();
});

test("collection progress names companies and says completed batches are kept", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />, { debug: false });
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  const source = FakeEventSource.last!;
  source.emit("stage", { name: "collect" });
  source.emit("progress", {
    stage: "collect",
    unit: "companies",
    done: 3,
    total: 10,
    postings: 42,
  });
  expect(
    (await screen.findAllByText("Reading job boards — 3 of 10 companies, 42 postings so far"))
      .length,
  ).toBeGreaterThan(0);
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("30");
  expect(screen.getByText(/Completed batches are saved/)).toBeTruthy();

  source.emit("progress", {
    stage: "collect",
    unit: "sources",
    done: 2,
    total: 4,
    postings: 50,
  });
  expect(
    (await screen.findAllByText("Reading job boards — 2 of 4 sources, 50 postings so far"))
      .length,
  ).toBeGreaterThan(0);
});

test("a partial search reports how many companies remain for the next search", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />, { debug: false });
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  FakeEventSource.last!.emit("done", {
    code: 0,
    summary: summary({ collected: 5, partial: true, remainingBoards: 7 }),
  });
  expect(await screen.findByText(/7 to check on the next search\./)).toBeTruthy();
});

test("a partial follow run also reports remaining companies", async () => {
  fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />, { debug: false });
  await screen.findByText(/CV: jane-doe.pdf/);

  fireEvent.click(screen.getByRole("button", { name: "Start setup and search" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=scan"));
  const scan = FakeEventSource.last!;
  scan.emit("progress", { stage: "directory", done: 30, total: 200, found: 12 });
  fireEvent.click(
    await screen.findByRole("button", { name: "Search the 12 companies found so far" }),
  );
  scan.emit("done", { code: 1, summary: null, error: "cancelled" });
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=follow"));
  FakeEventSource.last!.emit("done", {
    code: 0,
    summary: summary({
      added: 2,
      collected: 10,
      scored: 4,
      partial: true,
      remainingBoards: 3,
      seconds: 5,
    }),
  });
  expect(
    await screen.findByText(/Found 2 more companies · 10 postings · 4 scored\. 3 to check on the next search\. Took 5s\./),
  ).toBeTruthy();
});

test("a stopped run is not reported as a failure", async () => {
  fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  fireEvent.click(screen.getByRole("button", { name: "Start setup and search" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=scan"));

  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  FakeEventSource.last!.emit("done", { code: 1, summary: null, error: "cancelled" });

  // A stop is an outcome, not an error: the line must not turn red.
  await waitFor(() =>
    expect(document.querySelector("#searchStatus")?.className).toBe("note"),
  );
});

test("the sweep shows its count and hands over to the search early", async () => {
  fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  fireEvent.click(screen.getByRole("button", { name: "Start setup and search" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=scan"));
  const scan = FakeEventSource.last!;

  scan.emit("progress", { stage: "directory", done: 120, total: 909, found: 23 });
  expect(
    await screen.findByText(/Finding companies — 120 of 909 names checked, 23 with open roles/),
  ).toBeTruthy();
  expect(screen.getByText("Finding companies hiring for your roles")).toBeTruthy();
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("13");

  scan.emit("companies", { names: ["Alpha", "Beta"] });
  expect(await screen.findByText("Found so far: Alpha · Beta")).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Search the 23 companies found so far" }),
  );
  expect(scan.stopped).toBe(true);

  scan.emit("done", { code: 1, summary: null, error: "cancelled" });

  // One run does the rest: existing companies first, then each batch the sweep
  // finds, collected and scored as it lands.
  await waitFor(() =>
    expect(FakeEventSource.last?.url).toContain("action=follow"),
  );
  // The sweep continues inside the follow run, and the page says so.
  expect(await screen.findByText("Searching and finding companies")).toBeTruthy();
  FakeEventSource.last!.emit("progress", { stage: "directory", done: 120, total: 909, found: 23 });
  expect(
    await screen.findByText(/Finding companies — 120 of 909 names checked, 23 with open roles/),
  ).toBeTruthy();

  FakeEventSource.last!.emit("done", {
    code: 0,
    summary: summary({ collected: 120, added: 200, scored: 40 }),
  });
  expect(await screen.findByText(/120 collected/)).toBeTruthy();
});

test("the scan result pauses before the chained search", async () => {
  fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  fireEvent.click(screen.getByRole("button", { name: "Start setup and search" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=scan"));
  expect(await screen.findByRole("button", { name: /Building/ })).toBeTruthy();

  FakeEventSource.last!.emit("done", { code: 0, summary: summary({ added: 221 }) });

  const chained = (await screen.findByRole("button", {
    name: "Starting the search…",
  })) as HTMLButtonElement;
  expect(chained.disabled).toBe(true);
  expect(await screen.findByText(/221 companies found/)).toBeTruthy();
});

test("the guide does not block a returning visitor", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a search streams, shows the last line, and refreshes the matches", async () => {
  const server = fakeServer();
  installStreams();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  const before = server.calls.filter((call) => call.url.includes("/api/jobs")).length;
  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  expect(await screen.findByText("AI is working")).toBeTruthy();

  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  const source = FakeEventSource.last!;
  expect(source.url).toContain("action=run");

  const searching = (await screen.findByRole("button", { name: /Searching/ })) as HTMLButtonElement;
  expect(searching.disabled).toBe(true);

  source.emit("log", { text: "collecting boards\nscoring 4 postings\n" });
  expect((await screen.findAllByText(/scoring 4 postings/)).length).toBeGreaterThan(0);

  source.emit("done", {
    code: 0,
    summary: summary({ collected: 10, evaluated: 10, eligible: 2, scored: 2 }),
  });

  expect(
    await screen.findByText("10 collected · 10 checked · 2 scored"),
  ).toBeTruthy();
  await waitFor(() =>
    expect(server.calls.filter((call) => call.url.includes("/api/jobs")).length).toBeGreaterThan(
      before,
    ),
  );
  expect((screen.getByRole("button", { name: "Find jobs" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("a scan started from Settings survives the dialog closing", async () => {
  fakeServer({
    state: {
      profile: null,
      profileError: "no profile yet",
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  installStreams();
  renderWithClient(<App />);
  expect(await screen.findByText("Add your CV to begin")).toBeTruthy();
  expect(await screen.findByText("find your next role")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh company list" }));

  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=scan"));
  const scan = FakeEventSource.last!;
  // The dialog is gone, the stream is not.
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(scan.closed).toBe(false);

  // Progress and Stop are page-level, so a run with no CV still has them.
  expect(await screen.findByText("Finding companies")).toBeTruthy();
  // A Settings scan has no chained search owner, so it must not show a dead
  // early-search button even when companies have been found.
  scan.emit("progress", { stage: "directory", done: 30, total: 100, found: 25 });
  await screen.findByText(/Finding companies — 30 of 100 names checked/);
  expect(screen.queryByRole("button", { name: /Search the 25 companies found so far/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(scan.stopped).toBe(true);

  scan.emit("done", { code: 1, summary: null, error: "cancelled" });
  await waitFor(() => expect(screen.queryByText("Finding companies")).toBeNull());
});

test("a fresh install gets a first-run screen", async () => {
  fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  expect(screen.queryByText("Before the first search")).toBeNull();
  expect(screen.queryByText("Find companies, then jobs")).toBeNull();
  expect(screen.queryByText(/directory of companies hiring/)).toBeNull();
  expect(screen.queryByText(/15–20 minutes/)).toBeNull();
  expect(screen.queryByText(/Checked:/)).toBeNull();
  expect(screen.queryByText(/Ashby, Comeet, Greenhouse/)).toBeNull();
  expect(screen.getByRole("button", { name: "Start setup and search" })).toBeTruthy();
  expect(screen.getByText(/Keep this tab open/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Find jobs" })).toBeNull();
});

test("postings without a directory are not a first run", async () => {
  fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 6, active: 6, scored: 6, decisions: 0, rejects: 0 },
    },
  });
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  expect(screen.queryByRole("button", { name: "Start setup and search" })).toBeNull();
  const search = screen.getByRole("button", { name: "Find jobs" }) as HTMLButtonElement;
  expect(search.disabled).toBe(false);
  expect(
    (await screen.findByText(/No company list stored/)).textContent,
  ).toMatch(/re-scores the 6 postings/);
});

test("a built company list shows the search, not the setup screen", async () => {
  fakeServer({
    state: {
      boards: 221,
      lastScan: "2026-12-13T10:00:00.000Z",
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  expect(screen.getByRole("button", { name: "Find jobs" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start setup and search" })).toBeNull();
  expect(screen.getByText(/221 companies/)).toBeTruthy();
});

test("a profile file without a CV is still the pre-CV state", async () => {
  fakeServer({
    state: {
      profile: { ...stateFixture.profile!, cvFile: null },
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  renderWithClient(<App />);

  expect(await screen.findByRole("heading", { name: "From CV to a short list" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Find jobs/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start setup and search" })).toBeNull();
});

test("a run that ends with an error says so instead of showing success", async () => {
  fakeServer();
  installStreams();
  const { container } = renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  FakeEventSource.last!.emit("done", { code: 1, summary: null });

  const status = await screen.findByText("The run failed — try again.");
  expect(status.className).toMatch(/bad/);
  expect(container.querySelector("#searchStatus")).toBe(status);
});

test("a lost connection is reported and the button comes back", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  FakeEventSource.last!.fail();

  expect(await screen.findByText("Connection lost — try again.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Find jobs" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("Stop asks the engine to stop and waits for it to confirm", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  const source = FakeEventSource.last!;
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));

  // The stream stays open until the run actually ends, so a second run cannot
  // start against a worker that is still winding down.
  expect(source.stopped).toBe(true);
  expect(source.closed).toBe(false);
  expect(await screen.findByText("Stopping…")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: /Searching/ }) as HTMLButtonElement).disabled,
  ).toBe(true);

  source.emit("done", { code: 1, summary: null, error: "cancelled" });
  expect(await screen.findByText("Stopped — results may be partial.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Find jobs" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("a failed run names its reason instead of pointing at a log", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  FakeEventSource.last!.emit("done", {
    code: 1,
    summary: null,
    error: "no model key configured",
  });

  const status = await screen.findByText("The run failed: no model key configured");
  expect(status.className).toMatch(/bad/);
});

test("owner diagnostics show engine search logs during and after a run", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  const source = FakeEventSource.last!;
  source.emit("log", {
    text: "\ncollecting\nstage times · plan 1.2s · collect 4.5s · total 6.0s\n",
  });

  const diagnostics = await screen.findByLabelText("Search diagnostics");
  expect(diagnostics.textContent).toContain("stage times · plan 1.2s · collect 4.5s · total 6.0s");
  expect(diagnostics.textContent).toContain("collecting");

  source.emit("done", { code: 0, summary: summary({ collected: 2, scored: 1 }) });
  expect(screen.getByLabelText("Search diagnostics").textContent).toContain("stage times");
});

test("normal visitors never see the search diagnostics panel", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />, { debug: false });
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  FakeEventSource.last!.emit("log", { text: "stage times · total 2.0s\n" });
  expect(screen.queryByLabelText("Search diagnostics")).toBeNull();
});

test("the search diagnostics copy button copies the visible log", async () => {
  fakeServer();
  installStreams();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  try {
    renderWithClient(<App />);
    await screen.findByText("Mobile Team Lead");
    fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
    await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
    FakeEventSource.last!.emit("log", {
      text: "collected 2 postings from 1 source(s)\nscoring summary: 2 posting(s) · 1 batch\n",
    });
    const details = (await screen.findByLabelText("Search diagnostics")) as HTMLDetailsElement;
    details.open = true;
    fireEvent.click(within(details).getByRole("button", { name: "Copy logs" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "collected 2 postings from 1 source(s)\nscoring summary: 2 posting(s) · 1 batch",
      ),
    );
    expect(within(details).getByRole("button", { name: "Copied" })).toBeTruthy();
  } finally {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  }
});

test("owner diagnostics no longer expose the removed description length control", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  const details = (await screen.findByLabelText("Search diagnostics")) as HTMLDetailsElement;
  details.open = true;
  expect(within(details).queryByLabelText("Description characters")).toBeNull();
  expect(
    server.calls.some(
      (call) => call.url.includes("/api/settings") && call.body?.includes("descriptionChars"),
    ),
  ).toBe(false);
});

test("malformed SSE payloads are ignored instead of corrupting run state", async () => {
  fakeServer();
  installStreams();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  const source = FakeEventSource.last!;

  source.emitRaw("log", "{not json");
  source.emitRaw("progress", JSON.stringify({ stage: "bogus", done: 1, total: 2 }));
  source.emitRaw("batch", JSON.stringify({ companies: "ten", postings: 1, scored: 1 }));
  source.emitRaw("companies", JSON.stringify({ names: [1, 2] }));
  source.emitRaw("stage", JSON.stringify({ name: "" }));

  source.emit("progress", { stage: "collect", done: 1, total: 2 });
  expect(screen.queryByText(/1 of 2/)).toBeNull();
  source.emit("progress", { stage: "collect", unit: "companies", done: 1, total: 2 });
  expect(await screen.findByText(/1 of 2 companies/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /Searching/ })).toBeTruthy();

  source.emit("done", { code: "0", summary: null });
  expect(await screen.findByText("Connection lost — try again.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Find jobs" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("an existing directory imports a newer signed index before searching", async () => {
  const server = fakeServer({
    state: { boards: 222, lastScan: null },
    syncBoards: 1730,
  });
  installStreams();
  renderWithClient(<App />);
  expect(await screen.findByText(/222 companies in the directory/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  const urls = server.calls.map((call) => call.url);
  expect(urls.some((url) => url.includes("/api/companies/sync"))).toBe(true);
  expect(urls.some((url) => url.includes("action=scan"))).toBe(false);

  FakeEventSource.last!.emit("done", {
    code: 0,
    summary: summary({ collected: 0 }),
  });
  expect(await screen.findByText(/1,730 companies in the directory/)).toBeTruthy();
});

test("a failed sync keeps the existing directory and starts the search", async () => {
  const server = fakeServer({
    state: { boards: 222, lastScan: null },
    failSync: true,
  });
  installStreams();
  renderWithClient(<App />);
  await screen.findByText(/222 companies in the directory/);

  fireEvent.click(screen.getByRole("button", { name: "Find jobs" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  expect(server.calls.some((call) => call.url.includes("/api/companies/sync"))).toBe(true);
  expect(server.calls.some((call) => call.url.includes("action=scan"))).toBe(false);
});

test("a fresh browser imports the signed index and searches without scanning", async () => {
  const server = fakeServer({
    state: {
      boards: 0,
      lastScan: null,
      stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    },
    syncBoards: 1730,
  });
  installStreams();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  fireEvent.click(screen.getByRole("button", { name: "Start setup and search" }));
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  expect(server.calls.some((call) => call.url.includes("/api/companies/sync"))).toBe(true);
  expect(server.calls.some((call) => call.url.includes("action=scan"))).toBe(false);
});

test("pressing Find jobs while the index sync is pending starts one search", async () => {
  const server = fakeServer({
    state: { boards: 222, lastScan: null },
    syncBoards: 1730,
  });
  let release!: () => void;
  server.syncGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  installStreams();
  renderWithClient(<App />);
  await screen.findByText(/222 companies in the directory/);

  const button = screen.getByRole("button", { name: "Find jobs" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() =>
    expect(
      server.calls.filter((call) => call.url.includes("/api/companies/sync")),
    ).toHaveLength(1),
  );
  expect(FakeEventSource.last).toBeNull();
  release();
  await waitFor(() => expect(FakeEventSource.last?.url).toContain("action=run"));
  expect(server.calls.filter((call) => call.url.includes("/api/companies/sync"))).toHaveLength(1);
  expect(FakeEventSource.all.filter((stream) => stream.url.includes("action=run"))).toHaveLength(1);
});
