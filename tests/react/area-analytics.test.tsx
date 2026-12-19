import { expect, test, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

const { trackEvent } = vi.hoisted(() => ({ trackEvent: vi.fn() }));
vi.mock("../../src/ui/analytics.ts", () => ({ trackEvent }));

import App from "../../src/ui/App.tsx";
import { renderWithClient, US_LABELS } from "./helpers.tsx";
import { fakeServer, US_GROUPS, US_REGIONS } from "./server.ts";

test("saving and clearing areas emits area_filter_used without area values", async () => {
  trackEvent.mockClear();
  const server = fakeServer();
  renderWithClient(<App />);
  const center = await screen.findByRole("button", { name: "Center" });

  fireEvent.click(center);
  await waitFor(() =>
    expect(trackEvent).toHaveBeenCalledWith("area_filter_used", { result: "selected" }),
  );
  await waitFor(() =>
    expect(
      server.calls.some(
        (call) => call.url.includes("/api/regions") && call.body?.includes('"center"'),
      ),
    ).toBe(true),
  );
  for (const call of trackEvent.mock.calls) {
    expect(JSON.stringify(call)).not.toContain("center");
  }

  fireEvent.click(center);
  await waitFor(() =>
    expect(trackEvent).toHaveBeenCalledWith("area_filter_used", { result: "cleared" }),
  );
});

test("a failed area save rolls back and records no analytics event", async () => {
  trackEvent.mockClear();
  fakeServer({ failRegions: true });
  renderWithClient(<App />);
  const center = await screen.findByRole("button", { name: "Center" });

  fireEvent.click(center);
  expect(await screen.findByText("could not save regions")).toBeTruthy();
  expect(center.getAttribute("aria-pressed")).toBe("false");
  expect(trackEvent).not.toHaveBeenCalled();
});

test("toggling a Census group records selected and cleared without state values", async () => {
  trackEvent.mockClear();
  const server = fakeServer({
    state: {
      market: {
        country: "US",
        currency: "USD",
        period: "year",
        regions: US_REGIONS,
        groups: US_GROUPS,
        labels: US_LABELS,
      },
      regions: [],
    },
  });
  renderWithClient(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /All areas/ }));
  const dialog = await screen.findByRole("dialog", { name: "Area" });

  fireEvent.click(within(dialog).getByRole("button", { name: "Select all West" }));
  await waitFor(() => expect(server.state.regions).toHaveLength(13));
  expect(trackEvent).toHaveBeenCalledWith("area_filter_used", { result: "selected" });
  for (const call of trackEvent.mock.calls) {
    expect(JSON.stringify(call)).not.toContain("ca");
  }

  trackEvent.mockClear();
  fireEvent.click(within(dialog).getByRole("button", { name: "Clear West" }));
  await waitFor(() => expect(server.state.regions).toEqual([]));
  expect(trackEvent).toHaveBeenCalledWith("area_filter_used", { result: "cleared" });
});
