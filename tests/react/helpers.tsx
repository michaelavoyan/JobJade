import { StrictMode, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { StateResponse } from "../../src/shared/api.ts";
import { marketOptions } from "../../src/shared/market-options.ts";
import { MARKET_MANIFEST } from "../../src/shared/market-manifest.ts";
import { useDebugStore } from "../../src/ui/state/debug.ts";
import { useResultsStore } from "../../src/ui/state/results.ts";

export function renderWithClient(
  ui: ReactElement,
  options: { debug?: boolean; strict?: boolean } = {},
) {
  // Diagnostics are on in tests unless a test asks for the visitor's view.
  useDebugStore.setState({ debug: options.debug ?? true });
  useResultsStore.setState({ outdated: false });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      {options.strict ? <StrictMode>{ui}</StrictMode> : ui}
    </QueryClientProvider>,
  );
}

export const IL_LABELS: Record<string, string> = {"center": "Center", "north": "North", "south": "South", "jerusalem": "Jerusalem"};
export const US_LABELS: Record<string, string> = {"northeast": "Northeast", "midwest": "Midwest", "south": "South", "west": "West", "al": "Alabama", "ak": "Alaska", "az": "Arizona", "ar": "Arkansas", "ca": "California", "co": "Colorado", "ct": "Connecticut", "de": "Delaware", "dc": "District of Columbia", "fl": "Florida", "ga": "Georgia", "hi": "Hawaii", "id": "Idaho", "il": "Illinois", "in": "Indiana", "ia": "Iowa", "ks": "Kansas", "ky": "Kentucky", "la": "Louisiana", "me": "Maine", "md": "Maryland", "ma": "Massachusetts", "mi": "Michigan", "mn": "Minnesota", "ms": "Mississippi", "mo": "Missouri", "mt": "Montana", "ne": "Nebraska", "nv": "Nevada", "nh": "New Hampshire", "nj": "New Jersey", "nm": "New Mexico", "ny": "New York", "nc": "North Carolina", "nd": "North Dakota", "oh": "Ohio", "ok": "Oklahoma", "or": "Oregon", "pa": "Pennsylvania", "ri": "Rhode Island", "sc": "South Carolina", "sd": "South Dakota", "tn": "Tennessee", "tx": "Texas", "ut": "Utah", "vt": "Vermont", "va": "Virginia", "wa": "Washington", "wv": "West Virginia", "wi": "Wisconsin", "wy": "Wyoming"};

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
    labels: IL_LABELS,
  },
  regions: [],
  remoteAbroad: false,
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
  staleBoards: 0,
  neverCollected: 0,
  failedBoards: 0,
  dueBoards: 0,
  lastCollectionAt: null,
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
  markets: marketOptions(MARKET_MANIFEST),
  running: false,
};
