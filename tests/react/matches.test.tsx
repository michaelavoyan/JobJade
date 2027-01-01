import { expect, test } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { useRunStore } from "../../src/ui/state/run.ts";
import { fakeServer, jobFixture } from "./server.ts";

test("a card shows the score, the company and the two decisions", async () => {
  fakeServer();
  renderWithClient(<App />);

  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
  expect(screen.getByText("84%")).toBeTruthy();
  expect(screen.getByText("Example Corp · Tel Aviv")).toBeTruthy();
  expect(screen.getByText("direct domain match")).toBeTruthy();
  expect(screen.getByText("team size unspecified")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Applied/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Skip/ })).toBeTruthy();
  expect(screen.getByText("1 posting, best fit first")).toBeTruthy();
});

test("a card shows a local company monogram under the score", async () => {
  fakeServer();
  const { container } = renderWithClient(<App />);

  await screen.findByText("Mobile Team Lead");
  const mark = container.querySelector(".company-mark");
  expect(mark?.textContent).toBe("EX");
  expect(mark?.getAttribute("aria-hidden")).toBe("true");
  expect(mark?.getAttribute("title")).toBeNull();
  expect(mark?.className).toMatch(/^company-mark tone-[0-5]$/);
  const score = container.querySelector(".job-score > .score");
  expect(score).toBeTruthy();
  expect(score?.nextElementSibling).toBe(mark);
  expect(container.querySelectorAll("img").length).toBe(0);
});

test("a decision updates the match count", async () => {
  fakeServer();
  renderWithClient(<App />);
  expect(await screen.findByText("1 posting, best fit first")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /Skip/ }));

  expect(
    await screen.findByText("No posting scored 20% or above — press Find jobs to try again."),
  ).toBeTruthy();
});

test("the apply link opens safely in a new tab", async () => {
  fakeServer();
  renderWithClient(<App />);

  const link = (await screen.findByRole("link", { name: /Open posting/ })) as HTMLAnchorElement;
  expect(link.href).toBe("https://example.com/1");
  expect(link.target).toBe("_blank");
  expect(link.rel).toMatch(/noopener/);
});

test("job text is rendered as text, never as markup", async () => {
  fakeServer({ jobs: [{ ...jobFixture, company: "<img src=x onerror=alert(1)>" }] });
  const { container } = renderWithClient(<App />);

  await screen.findByText("Mobile Team Lead");
  expect(container.querySelectorAll("img").length).toBe(0);
  expect(screen.getByText(/<img src=x/)).toBeTruthy();
});

test("a card shows one location and keeps the rest in the tooltip", async () => {
  fakeServer({
    jobs: [
      {
        ...jobFixture,
        locations: ["Tel Aviv-Yafo, Gush Dan, Israel", "Tel Aviv, Israel - HQ"],
      },
    ],
  });
  renderWithClient(<App />);

  const meta = await screen.findByText(/Example Corp · Tel Aviv-Yafo/);
  expect(meta.textContent).not.toMatch(/Israel - HQ/);
  expect(meta.getAttribute("title")).toMatch(/Israel - HQ/);
});

test("before a CV the pane offers no preview run, only disabled filters and a hint", async () => {
  const server = fakeServer({
    sharedBoards: [{ ats: "lever", ident: "acme", name: "Acme" }],
    state: {
      profile: null,
      profileError: "no profile yet",
      stats: { jobs: 1690, active: 1690, scored: 0, decisions: 0, rejects: 0 },
    },
  });
  renderWithClient(<App />);

  expect(
    await screen.findByText(/Add your CV to start searching\. Filters unlock once jobs are found/),
  ).toBeTruthy();
  const search = screen.getByLabelText("Search jobs") as HTMLInputElement;
  const band = screen.getByLabelText("min fit") as HTMLInputElement;
  const remote = screen.getByRole("button", { name: "Remote" }) as HTMLButtonElement;
  const hybrid = screen.getByRole("button", { name: "Hybrid" }) as HTMLButtonElement;
  expect(search.disabled).toBe(true);
  expect(band.disabled).toBe(true);
  expect(remote.disabled).toBe(true);
  expect(hybrid.disabled).toBe(true);
  // No manual Refresh: the list refreshes on every batch, decision and focus.
  expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Preview open roles" })).toBeNull();
  expect(screen.queryByText(/Want a look around first/)).toBeNull();
  expect(screen.queryByText("Mobile Team Lead")).toBeNull();
  expect(server.calls.some((call) => call.url.includes("/api/preview"))).toBe(false);
});

test("filters stay disabled after a CV until jobs are found", async () => {
  fakeServer({
    jobs: [],
    boards: 0,
    state: { stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 } },
  });
  renderWithClient(<App />);
  expect(await screen.findByText(/Nothing collected yet/)).toBeTruthy();
  expect((screen.getByLabelText("Search jobs") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText("min fit") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Remote" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("collected but unscored postings leave filters disabled", async () => {
  fakeServer({
    jobs: [],
    boards: 0,
    state: { stats: { jobs: 1690, active: 1690, scored: 0, decisions: 0, rejects: 0 } },
  });
  renderWithClient(<App />);
  expect(
    await screen.findByText("No posting scored 20% or above — press Find jobs to try again."),
  ).toBeTruthy();
  expect((screen.getByLabelText("Search jobs") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText("min fit") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Remote" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("filters become enabled once jobs are found", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");
  expect((screen.getByLabelText("Search jobs") as HTMLInputElement).disabled).toBe(false);
  expect((screen.getByLabelText("min fit") as HTMLInputElement).disabled).toBe(false);
  expect((screen.getByRole("button", { name: "Remote" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("a score is green, amber or red by its band", async () => {
  fakeServer({
    jobs: [
      { ...jobFixture, id: "high", title: "High Fit", score: 82 },
      { ...jobFixture, id: "mid", title: "Mid Fit", score: 64 },
      { ...jobFixture, id: "low", title: "Low Fit", score: 30 },
    ],
  });
  const { container } = renderWithClient(<App />);
  await screen.findByText("High Fit");

  const bands = [...container.querySelectorAll(".job")].map((node) => node.className);
  expect(bands).toEqual(["job band-high best", "job band-mid", "job band-low"]);
  const scores = [...container.querySelectorAll(".score")].map((node) => node.textContent);
  expect(scores).toEqual(["82%", "64%", "30%"]);
});

test("nothing collected is named as the cause of no matches", async () => {
  fakeServer({
    jobs: [],
    boards: 0,
    state: { stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 } },
  });
  renderWithClient(<App />);

  expect(await screen.findByText(/Nothing collected yet/)).toBeTruthy();
});

test("a retired directory with postings is not called empty", async () => {
  // Boards can be switched off while their postings stay in the database.
  fakeServer({ jobs: [], boards: 0 });
  renderWithClient(<App />);

  expect(
    await screen.findByText("No posting scored 20% or above — press Find jobs to try again."),
  ).toBeTruthy();
  expect(screen.queryByText(/Nothing collected yet/)).toBeNull();
});

test("a dead server is reported instead of an empty list", async () => {
  fakeServer({ failJobs: true });
  renderWithClient(<App />);

  expect(await screen.findByText(/Could not reach the server/)).toBeTruthy();
});

test("a skip hides the card, offers undo, and undo brings it back", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: /Skip/ }));

  const toast = await screen.findByRole("status");
  expect(toast.textContent).toMatch(/Skipped · Example Corp — Mobile Team Lead/);
  await waitFor(() => expect(screen.queryByText("Mobile Team Lead")).toBeNull());
  expect(
    server.calls.some(
      (call) => call.url.includes("/api/feedback") && call.body?.includes('"label":"skipped"'),
    ),
  ).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Undo" }));

  await waitFor(() => {
    expect(
      server.calls.some((call) => call.url.includes("/api/undo") && call.body?.includes("abc123")),
    ).toBe(true);
  });
  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});

test("a decision that cannot be saved puts the card back and says so", async () => {
  fakeServer({ failFeedback: true });
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: /Applied/ }));

  const toast = await screen.findByRole("status");
  expect(toast.textContent).toMatch(/Could not save that decision/);
  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
});

test("a skip takes an optional note and sends it with the decision", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: /Skip/ }));
  const input = await screen.findByLabelText("Why you skipped this job");
  fireEvent.change(input, { target: { value: "no outsourcing" } });
  fireEvent.click(screen.getByRole("button", { name: "Save note" }));

  await waitFor(() => {
    expect(
      server.calls.some(
        (call) => call.url.includes("/api/feedback") && call.body?.includes("no outsourcing"),
      ),
    ).toBe(true);
  });
});

test("a run shows live cards without emptying the list and locks decisions", async () => {
  fakeServer();
  useRunStore.setState({ status: "running", label: "Collecting postings…" });
  try {
    const { container } = renderWithClient(<App settingsOn version="0.0.0" />);
    await screen.findByText("84%");
    const section = container.querySelector(".results") as HTMLElement;
    expect(section.getAttribute("aria-busy")).toBe("true");
    expect(section.classList.contains("live")).toBe(true);
    expect(section.classList.contains("stale")).toBe(false);
    expect(screen.getByText("updating")).toBeTruthy();
    expect(screen.getByText(/showing matches so far/)).toBeTruthy();
    expect(screen.getByText("84%")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Applied/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Skip/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Search jobs") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("min fit") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Remote" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.getByRole("link", { name: /Open posting/ })).toBeTruthy();
  } finally {
    useRunStore.setState({ status: "idle", label: "" });
  }
});

test("a live run with no scored matches yet explains what is happening", async () => {
  fakeServer({
    jobs: [],
    boards: 0,
    state: { stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 } },
  });
  useRunStore.setState({ status: "running", label: "Collecting postings…" });
  try {
    renderWithClient(<App />);
    expect(
      await screen.findByText("Looking for matches — they will appear here as they are scored."),
    ).toBeTruthy();
    expect((screen.getByLabelText("Search jobs") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("min fit") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Remote" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByText(/No posting scored 20% or above/)).toBeNull();
  } finally {
    useRunStore.setState({ status: "idle", label: "" });
  }
});

test("the fit input narrows the list and the address", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText("1 posting, best fit first");

  const input = screen.getByLabelText("min fit") as HTMLInputElement;
  // Blank means the 20% display floor; only an explicit higher minimum shows.
  expect(input.value).toBe("");
  expect(input.min).toBe("20");
  fireEvent.change(input, { target: { value: "70" } });

  await waitFor(() => {
    expect(
      server.calls.some((call) => call.url.includes("/api/jobs") && call.url.includes("min=70")),
    ).toBe(true);
  });
  expect(await screen.findByText(/at 70% or above/)).toBeTruthy();
});

test("jobs under 20% are never shown and min fit defaults to 20", async () => {
  const low = { ...jobFixture, id: "low", title: "Low Fit", score: 19 };
  const floor = { ...jobFixture, id: "floor", title: "Floor Fit", score: 20 };
  const server = fakeServer({ jobs: [low, floor] });
  renderWithClient(<App />);

  expect(await screen.findByText("Floor Fit")).toBeTruthy();
  expect(screen.queryByText("Low Fit")).toBeNull();
  const input = screen.getByLabelText("min fit") as HTMLInputElement;
  expect(input.value).toBe("");
  expect(input.min).toBe("20");
  expect(await screen.findByText("1 posting, best fit first")).toBeTruthy();

  fireEvent.change(input, { target: { value: "5" } });
  await waitFor(() => {
    expect(
      server.calls.some(
        (call) => call.url.includes("/api/jobs") && /[?&]min=20(?:&|$)/.test(call.url),
      ),
    ).toBe(true);
  });
  fireEvent.blur(input);
  expect(input.value).toBe("");
  expect(screen.queryByText("Low Fit")).toBeNull();

  fireEvent.change(input, { target: { value: "" } });
  fireEvent.blur(input);
  expect(input.value).toBe("");
  expect(screen.queryByText("Low Fit")).toBeNull();
});

test("a below-floor min in the address is clamped to 20 and cleaned up", async () => {
  window.history.replaceState(null, "", "/?min=19");
  const server = fakeServer();
  renderWithClient(<App />);
  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
  expect((screen.getByLabelText("min fit") as HTMLInputElement).value).toBe("");
  await waitFor(() => expect(window.location.search).toBe(""));
  await waitFor(() =>
    expect(
      server.calls.some(
        (call) => call.url.includes("/api/jobs") && /[?&]min=20(?:&|$)/.test(call.url),
      ),
    ).toBe(true),
  );
});

test("a fractional min in the address rounds like the input", async () => {
  window.history.replaceState(null, "", "/?min=20.6");
  const server = fakeServer();
  renderWithClient(<App />);
  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
  expect((screen.getByLabelText("min fit") as HTMLInputElement).value).toBe("21");
  await waitFor(() => expect(window.location.search).toBe("?min=21"));
  await waitFor(() =>
    expect(
      server.calls.some(
        (call) => call.url.includes("/api/jobs") && /[?&]min=21(?:&|$)/.test(call.url),
      ),
    ).toBe(true),
  );
});

test("an invalid min in the address falls back to the floor", async () => {
  window.history.replaceState(null, "", "/?min=abc");
  const server = fakeServer();
  renderWithClient(<App />);
  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
  expect((screen.getByLabelText("min fit") as HTMLInputElement).value).toBe("");
  await waitFor(() => expect(window.location.search).toBe(""));
  await waitFor(() =>
    expect(
      server.calls.some(
        (call) => call.url.includes("/api/jobs") && /[?&]min=20(?:&|$)/.test(call.url),
      ),
    ).toBe(true),
  );
});

test("search asks the server for the whole directory", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText("1 posting, best fit first");

  fireEvent.change(screen.getByLabelText("Search jobs"), { target: { value: "mobile" } });

  await waitFor(
    () => {
      expect(
        server.calls.some((call) => call.url.includes("/api/jobs") && call.url.includes("q=mobile")),
      ).toBe(true);
    },
    { timeout: 2_000 },
  );
  expect(await screen.findByText(/for “mobile”/)).toBeTruthy();
  const marks = screen.getAllByText("Mobile");
  expect(marks.some((node) => node.tagName === "MARK")).toBe(true);
});

test("an empty filtered list names the active filters instead of asking for a run", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText("1 posting, best fit first");

  fireEvent.change(screen.getByLabelText("Search jobs"), { target: { value: "zzz" } });
  fireEvent.change(screen.getByLabelText("min fit"), { target: { value: "90" } });
  fireEvent.click(screen.getByRole("button", { name: "Remote" }));

  expect(
    await screen.findByText(
      "No posting matches these filters: search “zzz”, min fit 90%, Remote.",
    ),
  ).toBeTruthy();
  expect((screen.getByLabelText("Search jobs") as HTMLInputElement).disabled).toBe(false);
});

test("remote and hybrid filters are sent to the server", async () => {
  const remoteJob = { ...jobFixture, id: "remote", title: "Remote Lead", score: 90, remote: true };
  const hybridJob = { ...jobFixture, id: "hybrid", title: "Hybrid Lead", score: 80, hybrid: true };
  const onsiteJob = { ...jobFixture, id: "onsite", title: "Onsite Lead", score: 70 };
  const server = fakeServer({ jobs: [remoteJob, hybridJob, onsiteJob] });
  renderWithClient(<App />);
  await screen.findByText("3 postings, best fit first");

  fireEvent.click(screen.getByRole("button", { name: "Hybrid" }));
  await waitFor(() => {
    expect(
      server.calls.some((call) => call.url.includes("/api/jobs") && call.url.includes("hybrid=1")),
    ).toBe(true);
  });
  expect(screen.getByRole("button", { name: "Hybrid" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(window.location.search).toContain("hybrid=1");
  expect(screen.getByRole("button", { name: "Remote" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  await waitFor(() => expect(screen.queryByText("Remote Lead")).toBeNull());
  expect(screen.getByText("Hybrid Lead")).toBeTruthy();
  expect(screen.queryByText("Onsite Lead")).toBeNull();
  expect(screen.getByText(/Example Corp · Hybrid/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Remote" }));
  await waitFor(() => {
    expect(
      server.calls.some(
        (call) =>
          call.url.includes("/api/jobs") &&
          call.url.includes("remote=1") &&
          call.url.includes("hybrid=1"),
      ),
    ).toBe(true);
  });
  expect(await screen.findByText("Remote Lead")).toBeTruthy();
  expect(screen.getByText("Hybrid Lead")).toBeTruthy();
  expect(screen.queryByText("Onsite Lead")).toBeNull();
});
