import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient, US_LABELS } from "./helpers.tsx";
import { fakeServer, US_GROUPS, US_REGIONS } from "./server.ts";
import { useRunStore } from "../../src/ui/state/run.ts";
import { MAX_INTERESTS } from "../../src/shared/profile.ts";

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

test("market labels and launch gates come from the state contract", async () => {
  fakeServer({
    state: {
      markets: [
        { code: "il", label: "Israel", launch: "public" },
        { code: "zz", label: "Exampleland", launch: "public" },
        { code: "xx", label: "Hiddenland", launch: "debug" },
      ],
    },
  });
  renderWithClient(<App />, { debug: false });
  const button = await screen.findByLabelText("Country");
  fireEvent.click(button);
  const options = within(screen.getByRole("listbox", { name: "Country" })).getAllByRole("option");
  expect(options.map((option) => option.textContent?.replace("✓", "").trim())).toEqual([
    "Israel",
    "Exampleland",
    "Hiddenland (coming soon)",
  ]);
  expect((options[1] as HTMLButtonElement).disabled).toBe(false);
  expect((options[2] as HTMLButtonElement).disabled).toBe(true);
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

test("the interest field keeps focus and accepts more labels while a save is pending", async () => {
  const server = fakeServer();
  let release!: () => void;
  server.interestsGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const input = container.querySelector("#interestInput") as HTMLInputElement;
  input.focus();
  fireEvent.change(input, { target: { value: "platform engineering," } });

  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(1));
  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/interests"))).toBe(true),
  );
  expect(document.activeElement).toBe(input);
  expect(input.disabled).toBe(false);
  expect(server.calls.filter((call) => call.url.includes("/api/interests")).length).toBe(1);

  // The next labels can be typed while the first save is still in flight.
  fireEvent.change(input, { target: { value: "developer tooling" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(2));
  fireEvent.change(input, { target: { value: "devops" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(3));
  expect(document.activeElement).toBe(input);
  expect(input.disabled).toBe(false);
  expect(server.calls.filter((call) => call.url.includes("/api/interests")).length).toBe(1);

  release();
  await waitFor(() =>
    expect(server.state.interests).toEqual(["platform engineering", "developer tooling", "devops"]),
  );
  const requests = server.calls.filter((call) => call.url.includes("/api/interests"));
  expect(requests.length).toBe(2);
  expect(requests.map((call) => JSON.parse(call.body ?? "{}"))).toEqual([
    { interests: ["platform engineering"] },
    { interests: ["platform engineering", "developer tooling", "devops"] },
  ]);
  expect(document.activeElement).toBe(input);
  expect(input.disabled).toBe(false);
});

test("queued interest edits still save after unmount", async () => {
  const server = fakeServer();
  let release!: () => void;
  server.interestsGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { container, unmount } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const input = container.querySelector("#interestInput") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "platform engineering," } });
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(1));
  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/interests"))).toBe(true),
  );
  fireEvent.change(input, { target: { value: "developer tooling" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(2));

  unmount();
  release();
  await waitFor(() =>
    expect(server.state.interests).toEqual(["platform engineering", "developer tooling"]),
  );
});

test("a failed interest save rolls back and keeps focus under StrictMode", async () => {
  fakeServer({ interests: ["platform engineering"], failInterests: true });
  const { container } = renderWithClient(<App />, { strict: true });
  await screen.findByText("CV: jane-doe.pdf");
  const input = container.querySelector("#interestInput") as HTMLInputElement;
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(1));

  input.focus();
  fireEvent.change(input, { target: { value: "developer tooling," } });

  expect(await screen.findByText("could not save interests")).toBeTruthy();
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(1));
  expect(container.querySelector("#tokenField .tag")?.textContent).toMatch(/platform engineering/);
  expect(document.activeElement).toBe(input);
  expect(input.disabled).toBe(false);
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

test("interest chips respect the shared cap", async () => {
  const server = fakeServer();
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");

  const input = container.querySelector("#interestInput") as HTMLInputElement;
  const values = Array.from({ length: MAX_INTERESTS + 2 }, (_, i) => `Topic ${i}`).join(", ");
  fireEvent.change(input, { target: { value: `${values},` } });

  await waitFor(() =>
    expect(container.querySelectorAll("#tokenField .tag").length).toBe(MAX_INTERESTS),
  );
  const last = server.calls.filter((call) => call.url.includes("/api/interests")).at(-1);
  expect(last?.body).toContain(`Topic ${MAX_INTERESTS - 1}`);
  expect(last?.body).not.toContain(`Topic ${MAX_INTERESTS}`);
});

test("a chip can be removed and returns focus to the interest field", async () => {
  const server = fakeServer({ interests: ["platform engineering"] });
  const { container } = renderWithClient(<App />);
  await screen.findByText("CV: jane-doe.pdf");
  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(1));

  const remove = screen.getByTitle("Remove") as HTMLButtonElement;
  remove.focus();
  fireEvent.click(remove);

  await waitFor(() => expect(container.querySelectorAll("#tokenField .tag").length).toBe(0));
  expect(
    server.calls.some(
      (call) => call.url.includes("/api/interests") && call.body?.includes('"interests":[]'),
    ),
  ).toBe(true);
  expect(document.activeElement).toBe(container.querySelector("#interestInput"));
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

test("remote-area preference is an unchecked opt-in saved for the profile", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  const checkbox = (await screen.findByRole("checkbox", {
    name: "Include remote roles outside my selected areas (same country only)",
  })) as HTMLInputElement;
  expect(checkbox.checked).toBe(false);

  fireEvent.click(checkbox);
  await waitFor(() => expect(server.state.remoteAbroad).toBe(true));
  expect(checkbox.checked).toBe(true);
  expect(
    server.calls.some(
      (call) =>
        call.url.includes("/api/remote-abroad") && call.body?.includes('"remoteAbroad":true'),
    ),
  ).toBe(true);

  fireEvent.click(checkbox);
  await waitFor(() => expect(server.state.remoteAbroad).toBe(false));
  expect(checkbox.checked).toBe(false);
});

test("a saved remote-area preference loads checked", async () => {
  fakeServer({ state: { remoteAbroad: true } });
  renderWithClient(<App />);
  const checkbox = (await screen.findByRole("checkbox", {
    name: "Include remote roles outside my selected areas (same country only)",
  })) as HTMLInputElement;
  expect(checkbox.checked).toBe(true);
});

test("a failed remote-area save rolls back and reports the error", async () => {
  const server = fakeServer({ failRemoteAbroad: true });
  renderWithClient(<App />);
  const checkbox = (await screen.findByRole("checkbox", {
    name: "Include remote roles outside my selected areas (same country only)",
  })) as HTMLInputElement;
  fireEvent.click(checkbox);
  expect(await screen.findByText("could not save remote preference")).toBeTruthy();
  await waitFor(() => expect(checkbox.checked).toBe(false));
  expect(server.state.remoteAbroad).toBe(false);
});

test("the US market shows a searchable grouped state picker", async () => {
  fakeServer({
    state: {
      market: {
        country: "US",
        currency: "USD",
        period: "year",
        regions: US_REGIONS,
        groups: US_GROUPS,
        labels: US_LABELS,
      },
    },
  });
  renderWithClient(<App />);
  const trigger = await screen.findByRole("button", { name: /All areas/ });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("dialog", { name: "Area" })).toBeNull();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Area" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const search = within(dialog).getByRole("searchbox", { name: "Search areas" });
  expect(document.activeElement).toBe(search);
  expect(within(dialog).getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
    "Northeast",
    "Midwest",
    "South",
    "West",
  ]);
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(51);
  expect(within(dialog).getByRole("checkbox", { name: "California" })).toBeTruthy();
  expect(within(dialog).getByRole("checkbox", { name: "District of Columbia" })).toBeTruthy();
  expect(within(dialog).getByRole("checkbox", { name: "Wyoming" })).toBeTruthy();
  expect(within(dialog).getByText("CA", { selector: ".region-option-code" })).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Clear areas" })).toBeNull();

  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Area" })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("search filters states by name or code and confines group actions to matches", async () => {
  const server = fakeServer({
    state: {
      market: {
        country: "US",
        currency: "USD",
        period: "year",
        regions: US_REGIONS,
        groups: US_GROUPS,
        labels: US_LABELS,
      },
    },
  });
  renderWithClient(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /All areas/ }));
  const dialog = await screen.findByRole("dialog", { name: "Area" });
  const search = within(dialog).getByRole("searchbox", { name: "Search areas" });

  fireEvent.change(search, { target: { value: "cal" } });
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
  expect(within(dialog).getByRole("checkbox", { name: "California" })).toBeTruthy();
  expect(within(dialog).getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
    "West",
  ]);

  fireEvent.change(search, { target: { value: "tx" } });
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
  expect(within(dialog).getByRole("checkbox", { name: "Texas" })).toBeTruthy();

  fireEvent.change(search, { target: { value: "zzz" } });
  expect(within(dialog).queryAllByRole("checkbox")).toHaveLength(0);
  expect(within(dialog).getByText("No matching areas")).toBeTruthy();

  fireEvent.change(search, { target: { value: "cal" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Select all West" }));
  await waitFor(() => expect(server.state.regions).toEqual(["ca"]));
  fireEvent.change(search, { target: { value: "" } });
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(51);
});

test("checkbox, group actions and Clear areas update state keys and chips", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  fireEvent.click(await screen.findByLabelText("Country"));
  fireEvent.click(screen.getByRole("option", { name: /United States/ }));
  await waitFor(() => expect(screen.getByText("USD · salaries per year")).toBeTruthy());
  const trigger = await screen.findByRole("button", { name: /All areas/ });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Area" });

  const california = within(dialog).getByRole("checkbox", { name: "California" });
  fireEvent.click(california);
  await waitFor(() => expect(server.state.regions).toEqual(["ca"]));
  expect((california as HTMLInputElement).checked).toBe(true);
  expect(screen.getByRole("button", { name: "Remove California" })).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Clear areas" })).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "Select all West" }));
  await waitFor(() => expect(server.state.regions).toHaveLength(13));
  expect((within(dialog).getByRole("checkbox", { name: "Wyoming" }) as HTMLInputElement).checked).toBe(
    true,
  );
  expect(within(dialog).getByRole("button", { name: "Clear West" })).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "Clear West" }));
  await waitFor(() => expect(server.state.regions).toEqual([]));
  expect(screen.queryByRole("button", { name: "Remove California" })).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "Clear areas" })).toBeNull();

  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Texas" }));
  await waitFor(() => expect(server.state.regions).toEqual(["tx"]));
  fireEvent.click(within(dialog).getByRole("button", { name: "Clear areas" }));
  await waitFor(() => expect(server.state.regions).toEqual([]));
  expect(screen.queryByRole("button", { name: "Remove Texas" })).toBeNull();
});

test("saved states show full-name summary and removable chips while closed", async () => {
  const server = fakeServer({
    state: {
      market: {
        country: "US",
        currency: "USD",
        period: "year",
        regions: US_REGIONS,
        groups: US_GROUPS,
        labels: US_LABELS,
      },
      regions: ["ca"],
    },
  });
  renderWithClient(<App />);
  const trigger = await screen.findByRole("button", { name: /1 area selected/ });
  expect(screen.queryByRole("dialog", { name: "Area" })).toBeNull();
  expect(screen.getByText("California", { selector: ".region-selected-chip span" })).toBeTruthy();
  const remove = screen.getByRole("button", { name: "Remove California" });
  expect(remove.getAttribute("title")).toBe("Remove");
  fireEvent.click(remove);
  await waitFor(() => expect(server.state.regions).toEqual([]));
  expect(screen.queryByRole("button", { name: "Remove California" })).toBeNull();
  expect(screen.getByRole("button", { name: /All areas/ })).toBeTruthy();
});

test("a new country reuses the grouped area picker from config labels alone", async () => {
  const server = fakeServer({
    state: {
      market: {
        country: "CA",
        currency: "CAD",
        period: "year",
        regions: ["on", "qc", "bc"],
        groups: { east: ["on", "qc"], west: ["bc"] },
        labels: {
          east: "Eastern provinces",
          west: "Western provinces",
          on: "Ontario",
          qc: "Quebec",
          bc: "British Columbia",
        },
      },
      regions: [],
    },
  });
  renderWithClient(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /All areas/ }));
  const dialog = await screen.findByRole("dialog", { name: "Area" });
  expect(within(dialog).getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
    "Eastern provinces",
    "Western provinces",
  ]);
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(3);
  expect(within(dialog).getByRole("checkbox", { name: "Ontario" })).toBeTruthy();
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search areas" }), {
    target: { value: "brit" },
  });
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
  expect(within(dialog).getByRole("checkbox", { name: "British Columbia" })).toBeTruthy();
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search areas" }), {
    target: { value: "" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Select all Eastern provinces" }));
  await waitFor(() => expect(server.state.regions).toEqual(["on", "qc"]));
  expect(screen.getByRole("button", { name: "Remove Ontario" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove Quebec" })).toBeTruthy();
});

test("the Where step hides area chips for markets without configured regions", async () => {
  fakeServer({
    state: {
      market: { country: "US", currency: "USD", period: "year", regions: [], groups: {}, labels: {} },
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

test("rapid Israel area toggles stay responsive and coalesce to the latest selection", async () => {
  const server = fakeServer();
  let release!: () => void;
  server.regionsGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  renderWithClient(<App />);
  await screen.findByLabelText("Country");

  const areaGroup = screen.getByRole("group", { name: "Area" });
  const center = within(areaGroup).getByRole("button", { name: "Center" });
  const north = within(areaGroup).getByRole("button", { name: "North" });

  fireEvent.click(center);
  expect(center.getAttribute("aria-pressed")).toBe("true");
  expect((north as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(north);
  expect(north.getAttribute("aria-pressed")).toBe("true");
  expect((center as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(center);
  expect(center.getAttribute("aria-pressed")).toBe("false");
  expect(north.getAttribute("aria-pressed")).toBe("true");

  release();
  await waitFor(() => expect(server.state.regions).toEqual(["north"]));
  expect(center.getAttribute("aria-pressed")).toBe("false");
  expect(north.getAttribute("aria-pressed")).toBe("true");
  expect(server.calls.filter((call) => call.url.includes("/api/regions"))).toHaveLength(2);
});
