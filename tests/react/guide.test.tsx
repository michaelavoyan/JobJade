import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

function preCvState() {
  return {
    profile: null,
    profileError: "no profile yet",
    boards: 0,
    lastScan: null,
    stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
  };
}

test("opening before a CV shows the guide inline with animation, not a popup", async () => {
  fakeServer({ state: preCvState() });
  renderWithClient(<App />);

  expect(await screen.findByRole("heading", { name: "From CV to a short list" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(/Add your CV\./)).toBeTruthy();
  expect(screen.getByText(/stay in this browser/)).toBeTruthy();
  expect(screen.getByText(/updated every night/)).toBeTruthy();
  expect(screen.queryByText(/15–20 minutes/)).toBeNull();
  expect(screen.getByText(/Applied or Skipped/)).toBeTruthy();
  expect(screen.getByText(/Scores are suggestions, not guarantees/)).toBeTruthy();
  expect(screen.queryByText(/add your model key in Settings/)).toBeNull();

  const inline = document.querySelector(".guide-inline");
  expect(inline).toBeTruthy();
  const flow = inline?.querySelector(".guide-flow");
  expect(flow).toBeTruthy();
  expect(flow?.getAttribute("aria-hidden")).toBe("true");
  expect(flow?.querySelectorAll(".guide-flow-step").length).toBe(4);
  expect(flow?.querySelectorAll(".guide-flow-dot").length).toBe(4);
  expect(flow?.textContent).toContain("CV");
  expect(flow?.textContent).toContain("Country");
  expect(flow?.textContent).toContain("Companies");
  expect(flow?.textContent).toContain("Matches");
});

test("the popup remains available on demand and carries the same animation", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "How it works" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "From CV to a short list" })).toBeTruthy();
  expect(dialog.querySelectorAll(".guide-flow-step").length).toBe(4);
});

test("Escape dismisses the guide", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);
  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "How it works" }));
  expect(await screen.findByRole("heading", { name: "From CV to a short list" })).toBeTruthy();

  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the guide can be reopened from the footer and from Settings", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "How it works" }));
  expect(await screen.findByRole("heading", { name: "From CV to a short list" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Get started" }));

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "How it works" }),
  );
  expect(await screen.findByRole("heading", { name: "From CV to a short list" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
});
