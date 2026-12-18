import { expect, test } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("before a CV the sample match demonstrates value without calling the API", async () => {
  const server = fakeServer({
    state: {
      profile: null,
      profileError: "no profile yet",
    },
  });
  renderWithClient(<App />);

  expect(await screen.findByText("Sample match")).toBeTruthy();
  expect(screen.getByText("Senior Engineering Manager")).toBeTruthy();
  expect(screen.getByText("87%")).toBeTruthy();
  expect(screen.getByText("Filtered out before scoring")).toBeTruthy();

  const callsBefore = server.calls.length;
  const applied = screen.getByRole("button", { name: /Applied/ });
  fireEvent.click(applied);
  expect(applied.getAttribute("aria-pressed")).toBe("true");
  expect(
    await screen.findByText("Sample: JobJade would learn from this choice."),
  ).toBeTruthy();
  expect(server.calls.length).toBe(callsBefore);
  expect(server.calls.some((call) => call.url.includes("/api/feedback"))).toBe(false);
});

test("the sample disappears once a CV is present", async () => {
  fakeServer();
  renderWithClient(<App />);

  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
  expect(screen.queryByText("Sample match")).toBeNull();
});
