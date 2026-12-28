import { useState } from "react";
import { expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { Dialog } from "../../src/ui/components/Dialog.tsx";
import { ResetDialog } from "../../src/ui/components/ResetDialog.tsx";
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

test("Dialog closes on backdrop click only, and exposes its aria-label", () => {
  const onClose = vi.fn();
  render(
    <Dialog onClose={onClose} className="onboarding" label="Example dialog">
      <button type="button">Inside</button>
    </Dialog>,
  );
  const dialog = screen.getByRole("dialog", { name: "Example dialog" });
  fireEvent.click(dialog);
  fireEvent.click(within(dialog).getByRole("button", { name: "Inside" }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(dialog.parentElement as HTMLElement);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("Dialog keeps focus on the panel when it has no focusable children", () => {
  render(
    <Dialog onClose={() => {}} className="onboarding" label="Read only">
      <p>No controls here.</p>
    </Dialog>,
  );
  const dialog = screen.getByRole("dialog", { name: "Read only" });
  expect(document.activeElement).toBe(dialog);
  fireEvent.keyDown(dialog, { key: "Tab" });
  expect(document.activeElement).toBe(dialog);
  fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(dialog);
});

test("canClose blocks both Escape and the backdrop", () => {
  const onClose = vi.fn();
  let allowed = false;
  const { rerender } = render(
    <Dialog
      onClose={onClose}
      className="onboarding"
      label="Blocked"
      canClose={() => allowed}
    >
      <button type="button">OK</button>
    </Dialog>,
  );
  const dialog = screen.getByRole("dialog", { name: "Blocked" });
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.click(dialog.parentElement as HTMLElement);
  expect(onClose).not.toHaveBeenCalled();
  allowed = true;
  rerender(
    <Dialog
      onClose={onClose}
      className="onboarding"
      label="Blocked"
      canClose={() => allowed}
    >
      <button type="button">OK</button>
    </Dialog>,
  );
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("closing one dialog restores focus to its opener", () => {
  function Opener() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        {open && (
          <Dialog onClose={() => setOpen(false)} className="onboarding" label="Single">
            <button type="button">Close me</button>
          </Dialog>
        )}
      </>
    );
  }
  render(<Opener />);
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Single" });
  expect(document.activeElement).toBe(dialog);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("ResetDialog blocks Escape and backdrop while the reset is in flight", async () => {
  const onClose = vi.fn();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as typeof fetch;
  try {
    render(<ResetDialog onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear everything" }));
    expect(await screen.findByRole("button", { name: "Clearing…" })).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
  } finally {
    globalThis.fetch = originalFetch;
  }
});
