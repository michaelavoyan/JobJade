import { test, expect } from "vitest";
import { screen } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { describeRun } from "../../src/ui/components/RunControls.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("a visitor sees no counters, plan internals or reject reasons", async () => {
  fakeServer({
    state: {
      rejects: [{ reason: "title_not_in_track", n: 12091 }],
      rejectSamples: ["Account Manager"],
      activeTracks: ["mobile_engineering_leadership"],
    },
  });
  const { container } = renderWithClient(<App settingsOn version="0.0.0" />, { debug: false });

  await screen.findByText("Where");
  expect(container.querySelector("#cvStatus")).toBeNull();
  expect(screen.queryByText("What")).toBeNull();
  expect(screen.queryByText(/Tracks:/)).toBeNull();
  expect(screen.queryByText(/dropped — why/)).toBeNull();
});

test("a run ends with a plain sentence when diagnostics are off", () => {
  const summary = {
    collected: 4145,
    inserted: null,
    evaluated: 4157,
    eligible: 16,
    scored: 16,
    matches: 0,
    found: null,
    stored: null,
    added: null,
    matchedRoles: null,
    errors: 0,
    failure: null,
    sources: 6,
  };
  expect(describeRun({ code: 0, summary }, false)).toBe(
    "Done. 4,145 postings read from 6 sources.",
  );
  expect(describeRun({ code: 0, summary }, true)).toBe(
    "4145 collected · 4157 checked · 16 scored · 6 sources",
  );
});

test("partial source and scoring failures are named in the run result", () => {
  const summary = {
    collected: 4,
    inserted: 4,
    evaluated: 4,
    eligible: 3,
    scored: 2,
    failed: 1,
    matches: 0,
    found: null,
    stored: null,
    added: null,
    matchedRoles: null,
    errors: 2,
    failure: null,
    sources: 4,
  };
  expect(describeRun({ code: 0, summary }, false)).toBe(
    "Done. 4 postings read from 4 sources. 2 source errors — results may be incomplete. 1 posting could not be scored.",
  );
  expect(describeRun({ code: 1, summary: null, error: "Could not read job boards: boom" }, false)).toBe(
    "The run failed: Could not read job boards: boom",
  );
});
