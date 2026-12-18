import { afterEach, beforeEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { useRunStore } from "../../src/ui/state/run.ts";
import { useToastStore } from "../../src/ui/state/toast.ts";
import { useSupportStore } from "../../src/ui/state/support.ts";
import { useGuideStore } from "../../src/ui/state/guide.ts";
import { useLocaleStore } from "../../src/ui/i18n/index.ts";

beforeEach(() => {
  // Returning visitor by default; the guide tests clear this flag themselves.
  localStorage.setItem("jobjade.guide.v1", "1");
  useGuideStore.setState({ show: false });
  useLocaleStore.getState().setLocale("en");
});

afterEach(() => {
  cleanup();
  // Matches keeps its band and search in the address; a file shares one.
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  // The toast store outlives a render; a leftover message would leak forward.
  useToastStore.getState().dismiss();
  useRunStore.setState({
    status: "idle",
    label: "",
    summary: null,
    kind: null,
    progress: null,
    phase: null,
    stage: null,
    foundCompanies: [],
    earlySearch: false,
    counters: { companies: 0, postings: 0, scored: 0 },
  });
  localStorage.clear();
  sessionStorage.clear();
  useSupportStore.setState({ show: false, prompt: false, enabled: false });
  useGuideStore.setState({ show: false });
});
