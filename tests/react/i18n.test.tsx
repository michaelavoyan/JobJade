import { expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { vi } from "vitest";
import App from "../../src/ui/App.tsx";
import { detectLocale, localeFromLanguages, translate, useLocaleStore } from "../../src/ui/i18n/index.ts";
import { describeDiscovery, describeRun } from "../../src/ui/components/RunControls.tsx";
import { SettingsFields } from "../../src/ui/components/SettingsPanel.tsx";
import { useRunStore } from "../../src/ui/state/run.ts";
import { renderWithClient } from "./helpers.tsx";
import { emptyLearning, fakeServer } from "./server.ts";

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

test("run, discovery and toast copy follow the active locale", async () => {
  const previous = useLocaleStore.getState().locale;
  try {
    useLocaleStore.getState().setLocale("ru");
    expect(describeDiscovery({ code: 1, summary: null, error: "boom" })).toBe(
      translate("ru", "Discovery failed: {reason}", { reason: "boom" }),
    );
    expect(describeRun({ code: 1, summary: null, error: "boom" }, false)).toBe(
      translate("ru", "The run failed: {reason}", { reason: "boom" }),
    );
    const debug = describeRun(
      {
        code: 0,
        summary: {
          collected: 2, inserted: 2, evaluated: 2, eligible: 2, scored: 2, matches: 0,
          found: null, stored: null, added: null, matchedRoles: null, errors: 0, failure: null,
          sources: 1, seconds: 3,
        },
      },
      true,
    );
    expect(debug).toContain(translate("ru", "{count} collected", { count: 2 }));
    expect(debug).toContain(translate("ru", "{count} source", { count: 1 }));
    fakeServer({
      jobs: [],
      decisions: [
        { jobId: "a", label: "skipped", company: "Example", title: "Role", at: "2026-01-01" },
      ],
    });
    renderWithClient(<App />);
    await screen.findByText(translate("ru", "{count} hidden", { count: 1 }));
    fireEvent.click(screen.getByRole("button", { name: translate("ru", "Restore all") }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: translate("ru", "Restore all") }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        translate("ru", "Restored {count} posting.", { count: 1 }),
      ),
    );
  } finally {
    useLocaleStore.getState().setLocale(previous);
  }
});

class LocaleStream {
  static last: LocaleStream | null = null;
  readonly url: string;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    LocaleStream.last = this;
  }
  addEventListener() {}
  close() {}
}

function settingsResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("settings import precedence warnings translate and follow locale changes", async () => {
  const previous = useLocaleStore.getState().locale;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("/api/settings")) throw new Error(`unexpected fetch ${url}`);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return settingsResponse({
          provider: body.provider ?? null,
          model: body.model ?? null,
          searchProvider: null,
          hasLlmKey: Boolean(body.llmKey),
          hasSearchKey: false,
          googleCx: null,
        });
      }
      return settingsResponse({
        provider: null,
        model: null,
        searchProvider: null,
        hasLlmKey: false,
        hasSearchKey: false,
        googleCx: null,
      });
    }),
  );
  try {
    useLocaleStore.getState().setLocale("ru");
    renderWithClient(<SettingsFields />);
    await screen.findByLabelText(translate("ru", "Model"));
    const content = "ANTHROPIC_API_KEY=a\nDEEPSEEK_API_KEY=d\nUNKNOWN_KEY=x\n";
    const file = new File([content], ".env", { type: "text/plain" });
    Object.defineProperty(file, "text", { value: async () => content });
    const input = screen.getByLabelText(translate("ru", "Import .env file")) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    const precedenceRu = translate(
      "ru",
      "{ignored} ignored; {used} takes precedence, as in the local server.",
      { ignored: "DEEPSEEK_API_KEY", used: "ANTHROPIC_API_KEY" },
    );
    expect(await screen.findByText((text) => text.includes(precedenceRu))).toBeTruthy();
    expect(
      screen.getByText((text) =>
        text.includes(translate("ru", "{key} is not used by the site.", { key: "UNKNOWN_KEY" })),
      ),
    ).toBeTruthy();

    useLocaleStore.getState().setLocale("he");
    const precedenceHe = translate(
      "he",
      "{ignored} ignored; {used} takes precedence, as in the local server.",
      { ignored: "DEEPSEEK_API_KEY", used: "ANTHROPIC_API_KEY" },
    );
    expect(await screen.findByText((text) => text.includes(precedenceHe))).toBeTruthy();
    expect(screen.queryByText((text) => text.includes(precedenceRu))).toBeNull();
  } finally {
    useLocaleStore.getState().setLocale(previous);
  }
});

test("Support link labels and provider notes follow the active locale", async () => {
  const previous = useLocaleStore.getState().locale;
  try {
    useLocaleStore.getState().setLocale("ru");
    const support = "https://github.com/sponsors/example";
    const tip = "https://ko-fi.com/example";
    const first = renderWithClient(<App supportUrl={support} tipUrl={tip} />);
    await screen.findByText(/Michael Avoyan/);
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: translate("ru", "Support") }));
    expect(
      screen.getByRole("link", {
        name: new RegExp(translate("ru", "Send a one-time tip via {provider}", { provider: "Ko-fi" })),
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: new RegExp(translate("ru", "Sponsor on GitHub Sponsors")) }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        translate(
          "ru",
          "No GitHub account is needed for the one-time tip. Both pages open in new tabs and handle the payment.",
        ),
      ),
    ).toBeTruthy();
    first.unmount();

    const genericTip = "https://example.com/support";
    renderWithClient(<App tipUrl={genericTip} />);
    await screen.findByText(/Michael Avoyan/);
    fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: translate("ru", "Support") }));
    expect(screen.getByRole("link", { name: new RegExp(translate("ru", "Send a one-time tip")) })).toBeTruthy();
    expect(
      screen.getByText(
        translate("ru", "{provider} opens in a new tab and handles the payment.", {
          provider: translate("ru", "the support page"),
        }),
      ),
    ).toBeTruthy();
  } finally {
    useLocaleStore.getState().setLocale(previous);
  }
});

test("the company-list refresh run label follows the active locale", async () => {
  const previous = useLocaleStore.getState().locale;
  fakeServer();
  vi.stubGlobal("EventSource", LocaleStream);
  LocaleStream.last = null;
  try {
    useLocaleStore.getState().setLocale("ru");
    renderWithClient(<App />);
    await screen.findByText(/Michael Avoyan/);
    fireEvent.click(screen.getByRole("button", { name: translate("ru", "Settings") }));
    fireEvent.click(screen.getByRole("button", { name: translate("ru", "Refresh company list") }));
    await waitFor(() =>
      expect(useRunStore.getState().label).toBe(translate("ru", "Refreshing the company list…")),
    );
  } finally {
    useRunStore.setState({ status: "idle" });
    useLocaleStore.getState().setLocale(previous);
  }
});

test("Settings export and import fallback errors follow the active locale", async () => {
  const previous = useLocaleStore.getState().locale;
  fakeServer({ failExport: true, failImport: true });
  try {
    useLocaleStore.getState().setLocale("ru");
    renderWithClient(<App />);
    await screen.findByText(/Michael Avoyan/);
    fireEvent.click(screen.getByRole("button", { name: translate("ru", "Settings") }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: translate("ru", "Export data") }));
    expect(await dialog.findByText(translate("ru", "could not export"))).toBeTruthy();

    const file = new File(["zip"], "backup.zip", { type: "application/zip" });
    const input = dialog.getByLabelText(translate("ru", "Import data file")) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole("button", { name: translate("ru", "Replace data") }));
    expect(await dialog.findByText(translate("ru", "could not import that file"))).toBeTruthy();
  } finally {
    useLocaleStore.getState().setLocale(previous);
  }
});

test("decision hook failures are shown in the active locale", async () => {
  const previous = useLocaleStore.getState().locale;
  fakeServer({
    jobs: [],
    decisions: [
      { jobId: "a", label: "skipped", company: "Example", title: "Role", at: "2026-01-01" },
    ],
    failFeedback: true,
  });
  try {
    useLocaleStore.getState().setLocale("ru");
    renderWithClient(<App />);
    await screen.findByText(translate("ru", "{count} hidden", { count: 1 }));
    const stage = screen.getByLabelText(translate("ru", "Stage for this posting")) as HTMLSelectElement;
    fireEvent.change(stage, { target: { value: "interview" } });
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        translate("ru", "Could not change that stage. Try again."),
      ),
    );
    expect(screen.getByRole("status").textContent).not.toContain("Could not change that stage");
  } finally {
    useLocaleStore.getState().setLocale(previous);
  }
});

test("constraint hook failures are shown in the active locale", async () => {
  const previous = useLocaleStore.getState().locale;
  fakeServer({
    learning: {
      ...emptyLearning,
      constraints: [
        {
          id: "domain_penalty:adtech",
          kind: "domain_penalty",
          value: "adtech",
          note: "no more adtech",
          status: "proposed",
          text: "Down-weight roles in adtech",
        },
      ],
    },
    failConstraint: true,
  });
  try {
    useLocaleStore.getState().setLocale("ru");
    renderWithClient(<App />);
    const keep = await screen.findByRole("button", { name: translate("ru", "Keep") });
    fireEvent.click(keep);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        translate("ru", "Could not save that change. Try again."),
      ),
    );
    expect(screen.getByRole("status").textContent).not.toContain("Could not save that change");
  } finally {
    useLocaleStore.getState().setLocale(previous);
  }
});
