import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("nested dialogs trap focus and Escape closes only the top dialog", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  const opener = screen.getByRole("button", { name: "Settings" });
  opener.focus();
  fireEvent.click(opener);
  const settings = screen.getByRole("dialog");
  fireEvent.click(within(settings).getByRole("button", { name: "Clear data" }));

  const dialogs = screen.getAllByRole("dialog");
  expect(dialogs).toHaveLength(2);
  const reset = dialogs[1];
  const buttons = within(reset).getAllByRole("button");
  const first = buttons[0];
  const last = buttons[buttons.length - 1];

  fireEvent.focus(first);
  fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "Tab" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });

  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(screen.getByRole("dialog")).toBe(settings);
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(opener);
});

test("the restore-all confirmation uses the accessible dialog, not window.confirm", async () => {
  const server = fakeServer({
    jobs: [],
    decisions: [
      { jobId: "a", label: "skipped", company: "Example", title: "Role", at: "2026-01-01" },
    ],
  });
  renderWithClient(<App />);
  await screen.findByText("1 hidden");
  const confirm = window.confirm;
  window.confirm = () => {
    throw new Error("window.confirm must not be used");
  };
  try {
    fireEvent.click(screen.getByRole("button", { name: "Restore all" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/Restore all 1 hidden postings/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Restore all" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(server.calls.some((call) => call.url.includes("/api/undo"))).toBe(true),
    );
  } finally {
    window.confirm = confirm;
  }
});
