import { expect, test, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

function longPage() {
  Object.defineProperty(document.documentElement, "scrollHeight", {
    value: 2400,
    configurable: true,
  });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
}

test("a reload waits for the page height and returns to the same scroll position", async () => {
  sessionStorage.setItem("jobjade.scroll.v1:/", "1200");
  const entries = vi
    .spyOn(performance, "getEntriesByType")
    .mockReturnValue([{ type: "reload" }] as unknown as PerformanceEntryList);
  const scrollTo = vi.fn();
  Object.defineProperty(window, "scrollTo", { value: scrollTo, configurable: true });
  longPage();
  fakeServer();

  try {
    renderWithClient(<App />);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 1200));
  } finally {
    entries.mockRestore();
    scrollTo.mockReset();
  }
});

test("a normal visit does not restore an old scroll position", async () => {
  sessionStorage.setItem("jobjade.scroll.v1:/", "900");
  const entries = vi
    .spyOn(performance, "getEntriesByType")
    .mockReturnValue([{ type: "navigate" }] as unknown as PerformanceEntryList);
  const scrollTo = vi.fn();
  Object.defineProperty(window, "scrollTo", { value: scrollTo, configurable: true });
  longPage();
  fakeServer();

  try {
    renderWithClient(<App />);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(scrollTo).not.toHaveBeenCalled();
  } finally {
    entries.mockRestore();
    scrollTo.mockReset();
  }
});
