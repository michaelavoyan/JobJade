import { expect, test, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Decision } from "../../src/shared/api.ts";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer, jobFixture } from "./server.ts";

const hiddenJobs: Decision[] = [
  { jobId: "a", label: "skipped", company: "Example Corp", title: "Mobile Team Lead", at: "2026-01-01" },
  { jobId: "b", label: "applied", company: "Example Holdings", title: "Data Team Lead", at: "2026-01-02" },
];

test("the hidden section is absent when nothing is hidden", async () => {
  fakeServer({ jobs: [] });
  const { container } = renderWithClient(<App />);

  await screen.findByText("No posting scored 20% or above — press Find jobs to try again.");
  expect(container.querySelector("#hiddenBox")).toBeNull();
});

test("hidden jobs are listed with a stage and a way back", async () => {
  const server = fakeServer({ jobs: [], decisions: hiddenJobs });
  const { container } = renderWithClient(<App />);

  expect(await screen.findByText("2 hidden")).toBeTruthy();
  expect(container.querySelector(".results > #hiddenBox")).toBeTruthy();
  const rows = container.querySelectorAll(".hidden-row");
  expect(rows.length).toBe(2);
  expect(rows[0].textContent).toMatch(/Example Corp/);
  expect(rows[0].textContent).toMatch(/skipped/);

  const stage = within(rows[0] as HTMLElement).getByLabelText(
    "Stage for this posting",
  ) as HTMLSelectElement;
  expect(stage.value).toBe("skipped");

  fireEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Restore" }));
  await waitFor(() => {
    expect(
      server.calls.some((call) => call.url.includes("/api/undo") && call.body?.includes('"a"')),
    ).toBe(true);
  });
});

test("hidden jobs can be searched before restoring one", async () => {
  const server = fakeServer({ jobs: [], decisions: hiddenJobs });
  const { container } = renderWithClient(<App />);
  await screen.findByText("2 hidden");

  const search = screen.getByLabelText("Search hidden jobs");
  fireEvent.change(search, { target: { value: "example holdings" } });
  await waitFor(() => expect(container.querySelectorAll(".hidden-row").length).toBe(1));
  expect(container.querySelector(".hidden-row")?.textContent).toMatch(/Example Holdings/);
  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/decisions?q=example"))).toBe(true),
  );

  fireEvent.change(search, { target: { value: "nothing-like-it" } });
  await waitFor(() => expect(container.querySelectorAll(".hidden-row").length).toBe(0));
  expect(await screen.findByText("No hidden job matches that search.")).toBeTruthy();
});

test("free-text search finds hidden jobs from their description and skills", async () => {
  const jobs = [
    { ...jobFixture, id: "js", company: "Example Corp", title: "Frontend Developer", description: "Build interfaces with JavaScript and React." },
    { ...jobFixture, id: "py", company: "Example Labs", title: "Python Engineer", description: "Django services and data pipelines." },
  ];
  const decisions: Decision[] = [
    { jobId: "js", label: "skipped", company: "Example Corp", title: "Frontend Developer", at: "2026-01-02" },
    { jobId: "py", label: "skipped", company: "Example Labs", title: "Python Engineer", at: "2026-01-01" },
  ];
  const server = fakeServer({ jobs, decisions });
  const { container } = renderWithClient(<App />);
  await screen.findByText("2 hidden");

  const search = screen.getByLabelText("Search hidden jobs");
  expect(search.getAttribute("placeholder")).toBe("Search title, skills or company");
  fireEvent.change(search, { target: { value: "javascript developer" } });

  await waitFor(() => expect(container.querySelectorAll(".hidden-row").length).toBe(1));
  expect(container.querySelector(".hidden-row")?.textContent).toMatch(/Frontend Developer/);
  expect(container.querySelector("#hiddenSummary")?.textContent).toBe("2 hidden");
  await waitFor(() =>
    expect(
      server.calls.some((call) =>
        call.url.includes("/api/decisions?q=javascript%20developer"),
      ),
    ).toBe(true),
  );
});

test("a failed hidden search reports the error instead of showing unrelated rows", async () => {
  fakeServer({ jobs: [], decisions: hiddenJobs, failDecisionSearch: true });
  const { container } = renderWithClient(<App />);
  await screen.findByText("2 hidden");

  fireEvent.change(screen.getByLabelText("Search hidden jobs"), {
    target: { value: "example" },
  });
  expect(await screen.findByText("Could not reach the server. Is it still running?")).toBeTruthy();
  expect(container.querySelectorAll(".hidden-row").length).toBe(0);
});

test("restoring a searched hidden job updates the count and keeps the query", async () => {
  const jobs = [
    { ...jobFixture, id: "js", company: "Example Corp", title: "Frontend Developer", description: "JavaScript and React." },
    { ...jobFixture, id: "py", company: "Example Labs", title: "Python Engineer", description: "Django APIs." },
  ];
  const decisions: Decision[] = [
    { jobId: "js", label: "skipped", company: "Example Corp", title: "Frontend Developer", at: "2026-01-02" },
    { jobId: "py", label: "skipped", company: "Example Labs", title: "Python Engineer", at: "2026-01-01" },
  ];
  const server = fakeServer({ jobs, decisions });
  const { container } = renderWithClient(<App />);
  await screen.findByText("2 hidden");
  const search = screen.getByLabelText("Search hidden jobs") as HTMLInputElement;
  fireEvent.change(search, { target: { value: "javascript developer" } });
  await waitFor(() => expect(container.querySelectorAll(".hidden-row").length).toBe(1));

  fireEvent.click(within(container.querySelector(".hidden-row") as HTMLElement).getByRole("button", { name: "Restore" }));
  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/undo") && call.body?.includes('"js"'))).toBe(true),
  );
  await waitFor(() => expect(screen.getByText("1 hidden")).toBeTruthy());
  await waitFor(() => expect(container.querySelectorAll(".hidden-row").length).toBe(0));
  expect(search.value).toBe("javascript developer");
  expect(screen.getByText("No hidden job matches that search.")).toBeTruthy();
});

test("a decided job's stage can change without restoring it", async () => {
  const server = fakeServer({ jobs: [], decisions: [hiddenJobs[0]] });
  renderWithClient(<App />);
  await screen.findByText("1 hidden");

  const stage = screen.getByLabelText("Stage for this posting") as HTMLSelectElement;
  expect(stage.value).toBe("skipped");

  fireEvent.change(stage, { target: { value: "interview" } });

  await waitFor(() => {
    expect(
      server.calls.some(
        (call) =>
          call.url.includes("/api/feedback") && call.body?.includes('"label":"interview"'),
      ),
    ).toBe(true);
  });
});

test("restore all asks first, then clears everything", async () => {
  const server = fakeServer({ jobs: [], decisions: hiddenJobs });
  renderWithClient(<App />);
  await screen.findByText("2 hidden");

  fireEvent.click(screen.getByRole("button", { name: "Restore all" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/Restore all 2 hidden postings/)).toBeTruthy();
  expect(dialog.getByText(/clears their Applied and Skipped labels/)).toBeTruthy();
  expect(server.calls.some((call) => call.url.includes("/api/undo"))).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Restore all" }));

  await waitFor(() => {
    expect(
      server.calls.some(
        (call) => call.url.includes("/api/undo") && call.body?.includes('"all":true'),
      ),
    ).toBe(true);
  });
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toMatch(/Restored 2 postings/);
});

test("restore all does nothing when the confirmation is declined", async () => {
  const server = fakeServer({ jobs: [], decisions: hiddenJobs });
  renderWithClient(<App />);
  await screen.findByText("2 hidden");

  fireEvent.click(screen.getByRole("button", { name: "Restore all" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(server.calls.some((call) => call.url.includes("/api/undo"))).toBe(false);
  expect(screen.getByText("2 hidden")).toBeTruthy();
});
