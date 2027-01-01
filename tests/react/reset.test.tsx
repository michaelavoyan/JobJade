import { expect, test } from "vitest";
import { waitFor } from "@testing-library/react";
import { fireEvent, render, screen } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";
import { ResetDialog } from "../../src/ui/components/ResetDialog.tsx";

test("clearing local data asks first, then calls the reset and keeps the rest", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear data" }));
  expect(screen.getByRole("heading", { name: "Clear all data" })).toBeTruthy();
  expect(server.calls.some((call) => call.url.includes("/api/reset"))).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("heading", { name: "Clear all data" })).toBeNull();
  expect(server.calls.some((call) => call.url.includes("/api/reset"))).toBe(false);
});

test("confirming clears everything and says it cannot be undone", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear data" }));
  expect(screen.getByText(/It cannot be undone/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear everything" }));

  await screen.findByRole("heading", { name: "Clear all data" });
  expect(server.calls.some((call) => call.url.includes("/api/reset") && call.method === "POST")).toBe(
    true,
  );
});


test("clearing data also resets the min fit and search filters in the address", async () => {
  window.history.replaceState(null, "", "/?min=85&q=lead&remote=1&hybrid=1");
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByRole("button", { name: "Find jobs" });
  const minFit = (await screen.findByLabelText("min fit")) as HTMLInputElement;
  expect(minFit.value).toBe("85");
  expect(screen.getByRole("button", { name: "Remote" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Hybrid" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear data" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear everything" }));

  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/reset") && call.method === "POST")).toBe(
      true,
    ),
  );
  await waitFor(() => expect(window.location.search).toBe(""));
});

test("Escape closes Settings, and from Clear data closes only the reset dialog", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear data" }));
  expect(screen.getByRole("heading", { name: "Clear all data" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("heading", { name: "Clear all data" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
});

test("importing data asks in its own dialog before replacing anything", async () => {
  const server = fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const input = screen.getByLabelText("Import data file") as HTMLInputElement;
  const file = new File(["zip"], "backup.zip", { type: "application/zip" });
  fireEvent.change(input, { target: { files: [file] } });

  expect(await screen.findByRole("heading", { name: "Replace all data?" })).toBeTruthy();
  expect(screen.getByText(/backup\.zip/)).toBeTruthy();
  expect(server.calls.some((call) => call.url.includes("/api/import"))).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("heading", { name: "Replace all data?" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();

  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(await screen.findByRole("button", { name: "Replace data" }));
  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/import"))).toBe(true),
  );
});

test("clearing is disabled while a run is in progress", () => {
  render(<ResetDialog running onClose={() => {}} />);
  expect(screen.getByText(/A run is in progress/)).toBeTruthy();
  const clear = screen.getByRole("button", { name: "Clear everything" }) as HTMLButtonElement;
  expect(clear.disabled).toBe(true);
});
