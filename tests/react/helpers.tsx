import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { StateResponse } from "../../src/shared/api.ts";
import { useDebugStore } from "../../src/ui/state/debug.ts";
import { useResultsStore } from "../../src/ui/state/results.ts";

export function renderWithClient(ui: ReactElement, options: { debug?: boolean } = {}) {
  // Diagnostics are on in tests unless a test asks for the visitor's view.
  useDebugStore.setState({ debug: options.debug ?? true });
  useResultsStore.setState({ outdated: false });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

export const stateFixture: StateResponse = {
  configDir: "/repo/config",
  llm: { configured: true, model: "deepseek-v4.1-flash" },
  profile: {
    name: "Jane Doe",
    cvFile: "jane-doe.pdf",
    field: "it",
    alsoFields: [],
    headline: "",
    years: 19,
    managementYears: 9,
    stack: 12,
    domains: 4,
    compFloor: null,
    locations: 5,
    tracks: [{ key: "b_senior_em", label: "Senior EM" }],
  },
  profileError: null,
  configError: null,
  market: {
    country: "IL",
    currency: "ILS",
    period: "month",
    regions: ["center", "north", "south", "jerusalem"],
    groups: {},
  },
  regions: [],
  interests: [],
  stats: { jobs: 1619, active: 1619, scored: 65, decisions: 2, rejects: 4810 },
  rejects: [],
  rejectSamples: [],
  planError: null,
  plan: {
    field: "Hi-Tech & Software",
    tracks: [{ key: "b", label: "Engineering Manager" }],
    exclusions: ["sales", "recruiter"],
  },
  activeTracks: [],
  trackTerms: [],
  tracksDebug: null,
  fields: [{ id: "it", label: "Hi-Tech & Software" }],
  boards: 28,
  lastScan: "2026-12-12T00:00:00.000Z",
  platforms: 5,
  sources: [
    { name: "comeet", label: "Comeet" },
    { name: "greenhouse", label: "Greenhouse" },
    { name: "lever", label: "Lever" },
    { name: "ashby", label: "Ashby" },
    { name: "remoteok", label: "Remote OK" },
    { name: "workable", label: "Workable" },
    { name: "hibob", label: "HiBob" },
    { name: "smartrecruiters", label: "SmartRecruiters" },
    { name: "workday", label: "Workday" },
  ],
  discovery: { configured: false },
  markets: ["il", "us"],
  running: false,
};
