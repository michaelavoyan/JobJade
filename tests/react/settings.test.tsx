import { expect, test, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { SettingsFields } from "../../src/ui/components/SettingsPanel.tsx";
import { describeDiscovery } from "../../src/ui/components/RunControls.tsx";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";
import { translate, useLocaleStore } from "../../src/ui/i18n/index.ts";

function respond(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("a .env file fills the settings and saves them", async () => {
  const posted: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("/api/settings")) throw new Error(`unexpected fetch ${url}`);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posted.push(body);
        return respond({
          provider: body.provider ?? null,
          model: body.model ?? null,
          searchProvider: body.searchProvider ?? null,
          hasLlmKey: Boolean(body.llmKey),
          hasSearchKey: Boolean(body.searchKey),
          googleCx: body.googleCx ?? null,
        });
      }
      return respond({
        provider: null,
        model: null,
        searchProvider: null,
        hasLlmKey: false,
        hasSearchKey: false,
        googleCx: null,
      });
    }),
  );

  renderWithClient(<SettingsFields />);
  await screen.findByLabelText("Model");

  const content = "LLM_MODEL=deepseek-chat\nDEEPSEEK_API_KEY=sk-test\n";
  const file = new File([content], ".env", { type: "text/plain" });
  Object.defineProperty(file, "text", { value: async () => content });

  const input = screen.getByLabelText("Import .env file") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });

  await waitFor(() => expect(posted.length).toBe(1));
  expect(posted[0]).toMatchObject({
    provider: "deepseek",
    llmKey: "sk-test",
    model: "deepseek-chat",
  });
  expect(await screen.findByText(/Imported DEEPSEEK_API_KEY, LLM_MODEL/)).toBeTruthy();
});

test("a field saves when it loses focus, with no save button", async () => {
  const posted: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("/api/settings")) throw new Error(`unexpected fetch ${url}`);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posted.push(body);
        return respond({
          provider: body.provider ?? null,
          model: body.model ?? null,
          searchProvider: body.searchProvider ?? null,
          hasLlmKey: Boolean(body.llmKey),
          hasSearchKey: Boolean(body.searchKey),
          googleCx: body.googleCx ?? null,
        });
      }
      return respond({
        provider: "deepseek",
        model: "existing-model",
        searchProvider: null,
        hasLlmKey: false,
        hasSearchKey: false,
        googleCx: null,
      });
    }),
  );

  renderWithClient(<SettingsFields />);
  const loaded = screen.getByLabelText("Model") as HTMLInputElement;
  await waitFor(() => expect(loaded.value).toBe("existing-model"));
  expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();

  const model = screen.getByLabelText("Model");
  fireEvent.change(model, { target: { value: "deepseek-chat" } });
  fireEvent.blur(model);
  await waitFor(() => expect(posted.length).toBe(1));
  expect(posted[0]).toMatchObject({ model: "deepseek-chat" });

  const key = screen.getByLabelText("AI key");
  fireEvent.change(key, { target: { value: "sk-test" } });
  fireEvent.blur(key);
  await waitFor(() => expect(posted.length).toBe(2));
  expect(posted[1]).toMatchObject({ llmKey: "sk-test" });
  await waitFor(() => expect((key as HTMLInputElement).value).toBe(""));
});

test("key fields have visible labels and a show toggle", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));

  expect(screen.getByText("AI key", { selector: "label" })).toBeTruthy();
  expect(screen.queryByText("Search key", { selector: "label" })).toBeNull();
  const key = screen.getByLabelText("AI key") as HTMLInputElement;
  expect(key.type).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "Show AI key" }));
  expect((screen.getByLabelText("AI key") as HTMLInputElement).type).toBe("text");
  expect(screen.getByRole("button", { name: "Hide AI key" })).toBeTruthy();
});

test("settings save status uses the active locale", async () => {
  fakeServer();
  useLocaleStore.setState({ locale: "ru" });
  try {
    const statuses: string[] = [];
    renderWithClient(<SettingsFields onStatus={(text) => statuses.push(text)} />);
    const model = await screen.findByLabelText("Модель");
    fireEvent.change(model, { target: { value: "deepseek-chat" } });
    fireEvent.blur(model);
    await waitFor(() => expect(statuses).toContain("Сохранено"));
    expect(statuses).not.toContain("Saved");
  } finally {
    useLocaleStore.setState({ locale: "en" });
  }
});

test("the dialog keeps Close outside the scrolling body", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));

  const dialog = screen.getByRole("dialog");
  const close = within(dialog).getByRole("button", { name: "Close" });
  expect(close.closest(".settings-actions")).toBeTruthy();
  expect(close.closest(".settings-body")).toBeNull();
});

test("owner mode has no key section at all", async () => {
  fakeServer();
  renderWithClient(<App settingsOn={false} />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.queryByText("Model and search")).toBeNull();
  expect(screen.queryByLabelText("Model")).toBeNull();
  expect(screen.queryByLabelText("AI key")).toBeNull();
});

class FakeStream {
  static last: FakeStream | null = null;
  listeners: Record<string, ((event: { data: string }) => void)[]> = {};
  onerror: (() => void) | null = null;
  readonly url: string;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeStream.last = this;
  }
  addEventListener(type: string, listener: (event: { data: string }) => void) {
    (this.listeners[type] ??= []).push(listener);
  }
  close() {
    this.closed = true;
  }
}

test("refreshing companies starts a scan and closes the panel", async () => {
  const server = fakeServer({ syncBoards: 1730 });
  vi.stubGlobal("EventSource", FakeStream);
  FakeStream.last = null;
  renderWithClient(<App />);
  await screen.findByText(/Find jobs/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByText(/companies in the directory/)).toBeNull();
  expect(dialog.queryByText(/JobJade checks/)).toBeNull();
  expect(dialog.queryByRole("heading", { name: "Companies" })).toBeNull();
  expect(dialog.getByText(/Look again for companies hiring in your field/)).toBeTruthy();
  expect(dialog.queryByText(/15 minutes/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh company list" }));
  await waitFor(() => expect(FakeStream.last?.url).toContain("action=scan"));

  const stream = FakeStream.last as unknown as FakeStream;
  expect(stream.url).toContain("action=scan");
  expect(server.calls.some((call) => call.url.includes("/api/companies/sync"))).toBe(true);
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull());
});

test("a sweep reports companies, not postings", () => {
  expect(
    describeDiscovery({
      code: 0,
      summary: { added: 3, matchedRoles: 40 } as never,
    }),
  ).toBe("3 new companies · 40 roles in your field");
  expect(describeDiscovery({ code: 1, summary: null })).toBe("Discovery failed — try again.");
  expect(describeDiscovery({ code: 1, summary: null, error: "Could not build the company list: directory down" })).toBe(
    "Discovery failed: Could not build the company list: directory down",
  );
});

test("imported .env warnings follow the active locale", async () => {
  const previous = useLocaleStore.getState().locale;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("/api/settings")) throw new Error(`unexpected fetch ${url}`);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return respond({
          provider: body.provider ?? null, model: body.model ?? null, searchProvider: null,
          hasLlmKey: Boolean(body.llmKey), hasSearchKey: false, googleCx: null,
        });
      }
      return respond({
        provider: null, model: null, searchProvider: null,
        hasLlmKey: false, hasSearchKey: false, googleCx: null,
      });
    }),
  );
  try {
    useLocaleStore.getState().setLocale("ru");
    renderWithClient(<SettingsFields />);
    await screen.findByLabelText(translate("ru", "Model"));
    const content = "DEEPSEEK_API_KEY=sk-test\nUNKNOWN_KEY=1\n";
    const file = new File([content], ".env", { type: "text/plain" });
    Object.defineProperty(file, "text", { value: async () => content });
    const input = screen.getByLabelText(translate("ru", "Import .env file")) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText(
      new RegExp(translate("ru", "{key} is not used by the site.", { key: "UNKNOWN_KEY" })),
    );
  } finally {
    useLocaleStore.getState().setLocale(previous);
  }
});

test("refreshing companies still scans when the signed index is unavailable", async () => {
  const server = fakeServer({ failSync: true });
  vi.stubGlobal("EventSource", FakeStream);
  FakeStream.last = null;
  renderWithClient(<App />);
  await screen.findByText(/Mobile Team Lead/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh company list" }));

  await waitFor(() => expect(FakeStream.last?.url).toContain("action=scan"));
  expect(server.calls.some((call) => call.url.includes("/api/companies/sync"))).toBe(true);
});

test("refreshing companies waits for the signed index before scanning", async () => {
  const server = fakeServer({ syncBoards: 1730 });
  let release!: () => void;
  server.syncGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal("EventSource", FakeStream);
  FakeStream.last = null;
  renderWithClient(<App />);
  await screen.findByText(/Mobile Team Lead/);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh company list" }));
  await waitFor(() =>
    expect(server.calls.some((call) => call.url.includes("/api/companies/sync"))).toBe(true),
  );
  const pending = screen.getByRole("button", {
    name: "Refreshing the company list…",
  }) as HTMLButtonElement;
  expect(pending.disabled).toBe(true);
  expect(FakeStream.last).toBeNull();

  release();
  await waitFor(() => expect(FakeStream.last?.url).toContain("action=scan"));
  expect(server.calls.filter((call) => call.url.includes("/api/companies/sync"))).toHaveLength(1);
  expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
});
