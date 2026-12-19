import { expect, test, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("reload shows widget skeletons instead of the empty template until state arrives", async () => {
  fakeServer();
  const inner = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (held && String(input).includes("/api/state")) {
        held = false;
        await gate;
      }
      return inner(input, init);
    }),
  );
  const { container } = renderWithClient(<App />);

  expect(container.querySelector(".wizard-loading")).toBeTruthy();
  expect(container.querySelector(".results-loading")).toBeTruthy();
  expect(container.querySelector("#subtitle .loading-bar")).toBeTruthy();
  expect(container.querySelectorAll(".skeleton-job").length).toBeGreaterThan(0);
  expect(screen.queryByText("Drop your CV here, or click to choose")).toBeNull();
  expect(screen.queryByText("Your CV")).toBeNull();
  expect(screen.queryByText("Add your CV to begin")).toBeNull();
  expect(
    screen.queryByText(/Your matches appear here after the first search/),
  ).toBeNull();

  await act(async () => {
    release();
  });

  expect(await screen.findByText("CV: jane-doe.pdf")).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "Welcome, Jane Doe!" })).toBeTruthy();
  expect(container.querySelector(".wizard-loading")).toBeNull();
  expect(container.querySelector(".results-loading")).toBeNull();
});

test("a local storage failure explains the problem and offers retry", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/state")) {
        throw new Error("The operation failed for an unknown transient reason (e.g. out of memory).");
      }
      return new Response(JSON.stringify({ jobs: [], total: 0, postings: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  renderWithClient(<App />);

  expect(await screen.findByRole("heading", { name: "Could not open local storage" })).toBeTruthy();
  expect(screen.getByText(/needs browser storage for its local database/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.getByText("Could not open local storage", { selector: "#resultsHint" })).toBeTruthy();
});
