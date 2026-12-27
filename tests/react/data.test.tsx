import { expect, test } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { useRunStore } from "../../src/ui/state/run.ts";
import { fakeServer } from "./server.ts";

test("the header opens one place for export, import, clearing and privacy", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
  const dialog = within(screen.getByRole("dialog"));
  for (const name of ["Export data", "Import data", "Clear data", "Privacy notice"]) {
    expect(dialog.getByRole("button", { name })).toBeTruthy();
  }
});

test("export asks the server for the archive", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Export data" }));

  await screen.findByRole("button", { name: "Export data" });
  expect(server.calls.some((call) => call.url.includes("/api/export"))).toBe(true);
});

test("clearing from the data panel still asks first", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear data" }));
  expect(screen.getByRole("heading", { name: "Clear all data" })).toBeTruthy();
  expect(server.calls.some((call) => call.url.includes("/api/reset"))).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Clear everything" }));
  await screen.findByRole("heading", { name: "Clear all data" });
  expect(server.calls.some((call) => call.url.includes("/api/reset"))).toBe(true);
});


test("a careers URL adds one company from Settings", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const url = screen.getByLabelText("Company careers URL");
  fireEvent.change(url, { target: { value: "https://example.wd5.myworkdayjobs.com/ExampleCareers" } });
  fireEvent.click(screen.getByRole("button", { name: "Add company" }));

  expect(await screen.findByText("Added Acme (lever).")).toBeTruthy();
  const call = server.calls.find((entry) => entry.url.includes("/api/discover"));
  expect(call?.body).toContain("https://example.wd5.myworkdayjobs.com/ExampleCareers");
  expect((url as HTMLInputElement).value).toBe("");
});

test("a blank careers URL is rejected before calling the server", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Add company" }));
  expect(await screen.findByText("Enter a careers page URL.")).toBeTruthy();
  expect(server.calls.some((entry) => entry.url.includes("/api/discover"))).toBe(false);
});

test("import data is disabled while a search is running", async () => {
  fakeServer();
  useRunStore.setState({ status: "running", label: "Collecting postings…" });
  try {
    renderWithClient(<App />);
    await screen.findByText(/19 years experience/);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const importButton = screen.getByRole("button", { name: "Import data" }) as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);
  } finally {
    useRunStore.setState({ status: "idle", label: "", progress: null });
  }
});
