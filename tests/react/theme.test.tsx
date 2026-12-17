import { expect, test } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";
import { useThemeStore } from "../../src/ui/theme.ts";

test("choosing a theme applies it and remembers it", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("radio", { name: "Light" }));

  expect(document.documentElement.dataset.theme).toBe("light");
  expect(localStorage.getItem("jobjade.theme.v1")).toBe("light");

  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("jobjade.theme.v1")).toBe("dark");
});

test("the browser chrome follows the theme", () => {
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  document.head.append(meta);

  useThemeStore.getState().set("dark");
  expect(meta.content).toBe("#0b0d0e");
  useThemeStore.getState().set("light");
  expect(meta.content).toBe("#eff2f1");

  meta.remove();
});

test("system follows the OS preference", async () => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  try {
    fakeServer();
    renderWithClient(<App />);
    await screen.findByText(/Find jobs/);

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("radio", { name: "System" }));

    expect(useThemeStore.getState().theme).toBe("system");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("jobjade.theme.v1")).toBe("system");
  } finally {
    window.matchMedia = original;
  }
});

test("the app header has no appearance picker; Appearance stays in Settings", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  expect(document.querySelector(".theme-menu")).toBeNull();
  expect(document.querySelector(".theme-button")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const choices = screen.getByRole("radiogroup", { name: "Appearance" });
  expect(choices).toBeTruthy();
  expect(screen.getByRole("radio", { name: "System" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Light" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Dark" })).toBeTruthy();
});
