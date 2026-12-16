import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("the header language menu switches English, Hebrew and Russian", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  const menuButton = () => document.querySelector(".lang-button") as HTMLButtonElement;
  expect(menuButton().getAttribute("aria-label")).toContain("English");
  fireEvent.click(menuButton());
  const list = () => within(document.querySelector(".lang-list") as HTMLElement);
  expect(list().getAllByRole("option")).toHaveLength(3);
  const options = list().getAllByRole("option");
  expect(options.map((option) => option.textContent?.trim())).toEqual(["🇺🇸English", "🇮🇱עברית", "🇷🇺Русский"]);

  fireEvent.click(list().getByRole("option", { name: /עברית/ }));
  expect(document.documentElement.dir).toBe("rtl");
  expect(document.documentElement.lang).toBe("he");
  expect(screen.getByRole("button", { name: "הגדרות" })).toBeTruthy();
  expect(localStorage.getItem("jobjade.locale.v1")).toBe("he");

  fireEvent.click(menuButton());
  fireEvent.click(list().getByRole("option", { name: /Русский/ }));
  await waitFor(() => expect(document.documentElement.dir).toBe("ltr"));
  expect(document.documentElement.lang).toBe("ru");
  expect(screen.getByRole("button", { name: "Настройки" })).toBeTruthy();

  fireEvent.click(menuButton());
  fireEvent.click(list().getByRole("option", { name: /English/ }));
  expect(document.documentElement.lang).toBe("en");
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
});
