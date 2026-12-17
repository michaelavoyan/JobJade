import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { detectLocale, localeFromLanguages } from "../../src/ui/i18n/index.ts";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("the header language menu switches English, Hebrew, Russian and Georgian", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/CV: jane-doe.pdf/);

  const menuButton = () => document.querySelector(".lang-button") as HTMLButtonElement;
  expect(menuButton().getAttribute("aria-label")).toContain("English");
  fireEvent.click(menuButton());
  const list = () => within(document.querySelector(".lang-list") as HTMLElement);
  expect(list().getAllByRole("option")).toHaveLength(4);
  const options = list().getAllByRole("option");
  expect(options.map((option) => option.textContent?.trim())).toEqual([
    "🇺🇸English",
    "🇮🇱עברית",
    "🇷🇺Русский",
    "🇬🇪ქართული",
  ]);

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
  fireEvent.click(list().getByRole("option", { name: /ქართული/ }));
  expect(document.documentElement.dir).toBe("ltr");
  expect(document.documentElement.lang).toBe("ka");
  expect(screen.getByRole("button", { name: "პარამეტრები" })).toBeTruthy();

  fireEvent.click(menuButton());
  fireEvent.click(list().getByRole("option", { name: /English/ }));
  expect(document.documentElement.lang).toBe("en");
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
});

test("system language detection maps browser locales and falls back to English", () => {
  expect(localeFromLanguages(["he-IL", "en-US"])).toBe("he");
  expect(localeFromLanguages(["iw-IL"])).toBe("he");
  expect(localeFromLanguages(["ru-RU"])).toBe("ru");
  expect(localeFromLanguages(["ka-GE"])).toBe("ka");
  expect(localeFromLanguages(["en-GB"])).toBe("en");
  expect(localeFromLanguages(["fr-FR", "he-IL"])).toBe("he");
  expect(localeFromLanguages(["fr-FR", "ka-GE"])).toBe("ka");
  expect(localeFromLanguages(["fr-FR", "de-DE"])).toBe("en");
  expect(localeFromLanguages([])).toBe("en");
});

test("a saved language choice wins over the browser language", () => {
  const original = Object.getOwnPropertyDescriptor(navigator, "languages");
  try {
    Object.defineProperty(navigator, "languages", {
      value: ["he-IL", "en-US"],
      configurable: true,
    });
    localStorage.removeItem("jobjade.locale.v1");
    expect(detectLocale()).toBe("he");

    localStorage.setItem("jobjade.locale.v1", "en");
    expect(detectLocale()).toBe("en");
  } finally {
    if (original) Object.defineProperty(navigator, "languages", original);
    else Reflect.deleteProperty(navigator, "languages");
  }
});
