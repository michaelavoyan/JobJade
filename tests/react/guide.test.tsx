import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("the first visit opens the guide once, then remembers it", async () => {
  localStorage.removeItem("jobjade.guide.v1");
  fakeServer();
  renderWithClient(<App />);

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "From CV to a short list" })).toBeTruthy();
  expect(within(dialog).getByText(/Add your CV\./)).toBeTruthy();
  expect(within(dialog).getByText(/stay in this browser/)).toBeTruthy();
  expect(within(dialog).getByText(/updated every night/)).toBeTruthy();
  expect(within(dialog).queryByText(/15–20 minutes/)).toBeNull();
  expect(within(dialog).getByText(/Applied or Skipped/)).toBeTruthy();
  expect(within(dialog).getByText(/Scores are suggestions, not guarantees/)).toBeTruthy();
  expect(within(dialog).queryByText(/add your model key in Settings/)).toBeNull();

  fireEvent.click(within(dialog).getByRole("button", { name: "Get started" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem("jobjade.guide.v1")).toBe("1");
});

test("the guide shows the animated pipeline strip", async () => {
  localStorage.removeItem("jobjade.guide.v1");
  fakeServer();
  renderWithClient(<App />);
  const dialog = await screen.findByRole("dialog");
  const flow = dialog.querySelector(".guide-flow");
  expect(flow).toBeTruthy();
  expect(flow?.getAttribute("aria-hidden")).toBe("true");
  expect(flow?.querySelectorAll(".guide-flow-step").length).toBe(4);
  expect(flow?.querySelectorAll(".guide-flow-dot").length).toBe(4);
  expect(flow?.textContent).toContain("CV");
  expect(flow?.textContent).toContain("Country");
  expect(flow?.textContent).toContain("Companies");
  expect(flow?.textContent).toContain("Matches");
});

test("Escape dismisses the guide", async () => {
  localStorage.removeItem("jobjade.guide.v1");
  fakeServer();
  renderWithClient(<App />);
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
