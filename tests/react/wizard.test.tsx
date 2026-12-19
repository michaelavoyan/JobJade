import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer, US_GROUPS, US_REGIONS } from "./server.ts";
import { useRunStore } from "../../src/ui/state/run.ts";

test("the CV panel greets the person by name and shows the CV file name", async () => {
  fakeServer();
  const { container } = renderWithClient(<App />);

  expect(await screen.findByText("CV: jane-doe.pdf")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Welcome, Jane Doe!" })).toBeTruthy();
  expect(container.querySelector("#dropTitle")?.textContent).toBe("jane-doe.pdf");
  expect(container.querySelector("#cvStatus")?.textContent).toMatch(/19 years experience/);
});

test("the CV input accepts PDF, DOCX and Markdown, but not plain text", async () => {
  fakeServer();
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  expect(input.accept).toMatch(/\.pdf/);
  expect(input.accept).toMatch(/\.docx/);
  expect(input.accept).toMatch(/\.md/);
  expect(input.accept).not.toMatch(/\.txt/);
});

test("uploading a CV shows a spinner until it finishes", async () => {
  const server = fakeServer();
  let release!: () => void;
  server.cvGate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const { container } = renderWithClient(<App />);
  await screen.findByText(/19 years experience/);

  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["cv"], "new-cv.pdf", { type: "application/pdf" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);

  const status = container.querySelector("#cvStatus") as HTMLElement;
  await waitFor(() => expect(status.querySelector(".spinner")).toBeTruthy());
  expect(status.textContent).toMatch(/new-cv\.pdf/);
  // A run started now would score against a half-written profile and plan.
  expect((screen.getByRole("button", { name: /Searching|Find jobs/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("AI is analyzing your CV")).toBeTruthy();
  expect(screen.getByText(/Understanding your experience/)).toBeTruthy();

  release();
  await waitFor(() => expect(status.querySelector(".spinner")).toBeNull());
  expect((screen.getByRole("button", { name: "Find jobs" }) as HTMLButtonElement).disabled).toBe(false);
  // The cards on screen were scored from the previous CV.
  expect(await screen.findByText(/outdated — run again/)).toBeTruthy();
  expect(screen.queryByText("AI is analyzing your CV")).toBeNull();
  expect(await screen.findByText(/CV analyzed · 19 years/)).toBeTruthy();
});

test("a CV that cannot be read says so instead of looking saved", async () => {
  fakeServer({ failCv: true });
  const { container } = renderWithClient(<App />);
  await screen.findByText(/19 years experience/);

  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["nope"], "broken.pdf", { type: "application/pdf" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);

  expect(await screen.findByText("could not read that file")).toBeTruthy();
});

test("the form has no step numbers and separates what from where", async () => {
  fakeServer();
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  expect(container.querySelectorAll(".step .n").length).toBe(0);
  const headings = [...container.querySelectorAll(".wizard h2")].map((h) => h.textContent?.trim());
  expect(headings.slice(0, 3)).toEqual(["Welcome, Jane Doe!", "What", "Where"]);

  expect(container.querySelector("#market")).toBeTruthy();
});

test("the What step is hidden when no plan exists yet", async () => {
  fakeServer({ state: { plan: null, planError: null } });
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");
  expect(screen.queryByRole("heading", { name: "What" })).toBeNull();
  expect(screen.queryByText(/The target is planned when you run/)).toBeNull();
  const headings = [...container.querySelectorAll(".wizard h2")].map((h) => h.textContent?.trim());
  expect(headings).not.toContain("What");
});

test("a plan error still shows the What step", async () => {
  fakeServer({ state: { plan: null, planError: "model unavailable" } });
  renderWithClient(<App />, { debug: false });
  expect(await screen.findByRole("heading", { name: "What" })).toBeTruthy();
  expect(screen.getByText(/Last plan attempt: model unavailable/)).toBeTruthy();
});

test("the target is shown from the plan, with its tracks", async () => {
  fakeServer();
  renderWithClient(<App />);

  expect(await screen.findByText("Hi-Tech & Software")).toBeTruthy();
  expect(screen.getByText(/Tracks: Engineering Manager/)).toBeTruthy();
});

test("the country dropdown offers the configured markets and selects the active one", async () => {
  fakeServer();
  renderWithClient(<App />);

  const button = await screen.findByLabelText("Country");
  expect(button.getAttribute("aria-haspopup")).toBe("listbox");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.textContent).toContain("Israel");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  const options = within(screen.getByRole("listbox", { name: "Country" })).getAllByRole("option");
  expect(options.map((option) => option.textContent?.replace("✓", "").trim())).toEqual([
    "Israel",
    "United States",
  ]);
  expect(options[0].getAttribute("aria-selected")).toBe("true");
  expect((options[1] as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText("ILS · salaries per month")).toBeTruthy();
});

test("the US market is disabled and marked coming soon unless owner diagnostics are on", async () => {
  fakeServer();
  renderWithClient(<App />, { debug: false });
  const button = await screen.findByLabelText("Country");
  fireEvent.click(button);
  const options = within(screen.getByRole("listbox", { name: "Country" })).getAllByRole("option");
  expect(options).toHaveLength(2);
  expect(options[0].textContent).toContain("Israel");
  expect(options[1].textContent).toContain("United States (coming soon)");
  expect((options[1] as HTMLButtonElement).disabled).toBe(true);
});

test("a debug user can switch to the US market", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  const button = await screen.findByLabelText("Country");
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: /United States/ }));
  await waitFor(() => expect(screen.getByText("USD · salaries per year")).toBeTruthy());
  expect(button.textContent).toContain("United States");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(server.calls.some((call) => call.url.includes("/api/market") && call.body?.includes('"us"'))).toBe(true);
});

test("the country dropdown closes on Escape and supports arrow keys", async () => {
  fakeServer();
  renderWithClient(<App />);
  const button = await screen.findByLabelText("Country");
  fireEvent.keyDown(button, { key: "ArrowDown" });
  const list = await screen.findByRole("listbox", { name: "Country" });
  await waitFor(() => expect(document.activeElement?.textContent).toContain("United States"));
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
  await waitFor(() => expect(document.activeElement?.textContent).toContain("Israel"));
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(button);
});

test("interests render as chips inside the field", async () => {
  fakeServer({ interests: ["platform engineering"] });
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const field = container.querySelector("#tokenField") as HTMLElement;
  await waitFor(() => expect(field.querySelectorAll(".tag").length).toBe(1));
  const chip = field.querySelector(".tag") as HTMLElement;
  expect(chip.textContent).toMatch(/platform engineering/);
  expect(chip.querySelector("button")?.title).toBe("Remove");
  expect(field.querySelector("input")).toBeTruthy();
});

test("typing a comma turns the text into a chip immediately", async () => {
  const server = fakeServer();
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const input = container.querySelector("#interestInput") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "developer tooling," } });

  await waitFor(() => expect(input.value).toBe(""));
  expect(container.querySelector("#tokenField .tag")?.textContent).toMatch(/developer tooling/);
  expect(
    server.calls.some(
      (call) =>
        call.url.includes("/api/interests") && call.body?.includes('"developer tooling"'),
    ),
  ).toBe(true);
});

test("backspace on an empty field removes the last chip", async () => {
  const server = fakeServer({ interests: ["platform engineering"] });
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const input = container.querySelector("#interestInput") as HTMLInputElement;
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(1));

  fireEvent.keyDown(input, { key: "Backspace" });

  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(0));
  expect(
    server.calls.some(
      (call) => call.url.includes("/api/interests") && call.body?.includes('"interests":[]'),
    ),
  ).toBe(true);
});

test("a comma-separated phrase becomes several interest tags", async () => {
  const server = fakeServer();
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const input = container.querySelector("#interestInput") as HTMLInputElement;
  fireEvent.change(input, {
    target: { value: "platform engineering, developer tooling ,  devrel " },
  });
  fireEvent.keyDown(input, { key: "Enter" });

  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(3));
  const last = server.calls.filter((call) => call.url.includes("/api/interests")).at(-1);
  expect(last?.body).toContain("platform engineering");
  expect(last?.body).toContain("developer tooling");
  expect(last?.body).toContain("devrel");
  expect(input.value).toBe("");
});

test("a chip can be removed", async () => {
  const server = fakeServer({ interests: ["platform engineering"] });
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(1));

  fireEvent.click(screen.getByTitle("Remove"));

  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(0));
  expect(
    server.calls.some(
      (call) => call.url.includes("/api/interests") && call.body?.includes('"interests":[]'),
    ),
  ).toBe(true);
});

test("the CV drop zone is locked while a run is in progress", async () => {
  const server = fakeServer();
  useRunStore.setState({ status: "running", label: "Collecting postings…" });
  try {
    const { container } = renderWithClient(<App />);
    await screen.findByText(/19 years experience/);

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.disabled).toBe(true);
    const drop = container.querySelector("#drop") as HTMLElement;
    expect(drop.getAttribute("aria-disabled")).toBe("true");
    expect(drop.className).toMatch(/locked/);

    const file = new File(["cv"], "ignored.pdf", { type: "application/pdf" });
    fireEvent.drop(drop, { dataTransfer: { files: [file] } });
    expect(server.calls.some((call) => call.url.includes("/api/cv"))).toBe(false);
  } finally {
    useRunStore.setState({ status: "idle", label: "" });
  }
});

test("a finished upload says CV ready when diagnostics are off", async () => {
  fakeServer();
  const { container } = renderWithClient(<App />, { debug: false });
  await screen.findByText("Where");

  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["cv"], "new-cv.pdf", { type: "application/pdf" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);

  expect(await screen.findByText("CV ready")).toBeTruthy();
});

test("a saved area is initially selected and areas hide when the market has none", async () => {
  fakeServer({ regions: ["center"] });
  renderWithClient(<App />);
  const center = await screen.findByRole("button", { name: "Center" });
  expect(center.getAttribute("aria-pressed")).toBe("true");
});

test("the US market shows collapsed Census groups with compact state chips", async () => {
  fakeServer({
    state: {
      market: {
        country: "US",
        currency: "USD",
        period: "year",
        regions: US_REGIONS,
        groups: US_GROUPS,
      },
    },
  });
  renderWithClient(<App />);
  const group = await screen.findByRole("group", { name: "Area" });
  const buttons = within(group).getAllByRole("button");
  const groupToggles = buttons.filter((entry) => entry.classList.contains("region-group-toggle"));
  expect(groupToggles.map((entry) => entry.getAttribute("aria-label"))).toEqual([
    "Northeast",
    "Midwest",
    "South",
    "West",
  ]);
  for (const toggle of groupToggles) expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(
    buttons.filter((entry) => entry.classList.contains("region-state-chip")),
  ).toHaveLength(0);

  for (const label of ["Northeast", "Midwest", "South", "West"]) {
    fireEvent.click(within(group).getByRole("button", { name: label }));
    expect(within(group).getByRole("button", { name: label }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  }
  const stateChips = within(group)
    .getAllByRole("button")
    .filter((entry) => entry.classList.contains("region-state-chip"));
  expect(stateChips).toHaveLength(51);
  expect(
    stateChips.find((entry) => entry.getAttribute("aria-label") === "California")?.textContent,
  ).toBe("CA");
  expect(
    stateChips.find((entry) => entry.getAttribute("aria-label") === "District of Columbia")
      ?.textContent,
  ).toBe("DC");
  expect(stateChips.find((entry) => entry.getAttribute("aria-label") === "Wyoming")?.textContent).toBe(
    "WY",
  );
});

test("switching to the US market shows state chips and group-controlled selection", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  const button = await screen.findByLabelText("Country");
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: /United States/ }));
  await waitFor(() => expect(screen.getByText("USD · salaries per year")).toBeTruthy());
  const group = await screen.findByRole("group", { name: "Area" });

  // The explicit Select all action works without expanding the group.
  fireEvent.click(within(group).getByRole("button", { name: "Select all West" }));
  await waitFor(() => expect(server.state.regions).toHaveLength(13));
  await waitFor(() =>
    expect(within(group).getByRole("button", { name: "Clear West" }).getAttribute("aria-pressed")).toBe(
      "true",
    ),
  );
  expect(within(group).getByRole("button", { name: "West" }).getAttribute("aria-expanded")).toBe(
    "false",
  );

  fireEvent.click(within(group).getByRole("button", { name: "West" }));
  expect(
    within(group)
      .getAllByRole("button")
      .filter((entry) => entry.classList.contains("region-state-chip")),
  ).toHaveLength(13);
  const california = within(group).getByRole("button", { name: "California" });
  expect(california.textContent).toBe("CA");
  fireEvent.click(california);
  await waitFor(() => expect(server.state.regions).toHaveLength(12));
  await waitFor(() =>
    expect(
      within(group).getByRole("button", { name: "Select all West" }).getAttribute("data-partial"),
    ).toBe("true"),
  );

  fireEvent.click(within(group).getByRole("button", { name: "Select all West" }));
  await waitFor(() => expect(server.state.regions).toHaveLength(13));
  fireEvent.click(within(group).getByRole("button", { name: "Clear West" }));
  await waitFor(() => expect(server.state.regions).toEqual([]));
  await waitFor(() =>
    expect(
      within(group).getByRole("button", { name: "Select all West" }).getAttribute("aria-pressed"),
    ).toBe("false"),
  );
});

test("the Northeast group selects its nine states and clears them again", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  const button = await screen.findByLabelText("Country");
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: /United States/ }));
  await waitFor(() => expect(screen.getByText("USD · salaries per year")).toBeTruthy());
  const group = await screen.findByRole("group", { name: "Area" });
  fireEvent.click(within(group).getByRole("button", { name: "Northeast" }));
  fireEvent.click(within(group).getByRole("button", { name: "Select all Northeast" }));
  await waitFor(() => expect(server.state.regions).toEqual(US_GROUPS.northeast));
  const states = [
    "Connecticut",
    "Maine",
    "Massachusetts",
    "New Hampshire",
    "New Jersey",
    "New York",
    "Pennsylvania",
    "Rhode Island",
    "Vermont",
  ];
  for (const state of states) {
    expect(within(group).getByRole("button", { name: state }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  }
  expect(within(group).getByRole("button", { name: "Connecticut" }).textContent).toBe("CT");
  fireEvent.click(within(group).getByRole("button", { name: "Clear Northeast" }));
  await waitFor(() => expect(server.state.regions).toEqual([]));
});

test("a saved US state opens its Census group on load", async () => {
  fakeServer({
    state: {
      market: {
        country: "US",
        currency: "USD",
        period: "year",
        regions: US_REGIONS,
        groups: US_GROUPS,
      },
      regions: ["ca"],
    },
  });
  renderWithClient(<App />);
  const group = await screen.findByRole("group", { name: "Area" });
  await waitFor(() =>
    expect(within(group).getByRole("button", { name: "West" }).getAttribute("aria-expanded")).toBe(
      "true",
    ),
  );
  expect(within(group).getByRole("button", { name: "Northeast" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  const california = within(group).getByRole("button", { name: "California" });
  expect(california.getAttribute("aria-pressed")).toBe("true");
  expect(california.textContent).toBe("CA");
  expect(
    within(group).getByRole("button", { name: "Select all West" }).getAttribute("data-partial"),
  ).toBe("true");
});

test("the Where step hides area chips for markets without configured regions", async () => {
  fakeServer({
    state: {
      market: { country: "US", currency: "USD", period: "year", regions: [], groups: {} },
      regions: [],
    },
  });
  renderWithClient(<App />);
  await screen.findByLabelText("Country");
  expect(screen.queryByRole("group", { name: "Area" })).toBeNull();
});

test("the Where step lets the user pick areas and saves them", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByLabelText("Country");

  const areaGroup = screen.getByRole("group", { name: "Area" });
  expect(within(areaGroup).getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Center",
    "North",
    "South",
    "Jerusalem",
  ]);
  const center = within(areaGroup).getByRole("button", { name: "Center" });
  expect(center.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(center);
  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/regions") && call.body?.includes('"center"'))).toBe(true),
  );
  expect(center.getAttribute("aria-pressed")).toBe("true");
  expect(server.state.regions).toEqual(["center"]);

  fireEvent.click(center);
  await waitFor(() => expect(server.state.regions).toEqual([]));
  expect(center.getAttribute("aria-pressed")).toBe("false");
});
