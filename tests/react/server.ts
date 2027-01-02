import { vi } from "vitest";
import type {
  Decision,
  LearningResponse,
  ScoredJob,
  Stage,
  StateResponse,
} from "../../src/shared/api.ts";
import { IL_LABELS, stateFixture, US_LABELS } from "./helpers.tsx";
import { normalizeMinDisplayScore } from "../../src/shared/score.ts";
import { normalizeDecisionQuery } from "../../src/shared/search.ts";
import { searchDecisions } from "../../src/engine/decision-search.ts";

export const US_GROUPS: Record<string, string[]> = {
  northeast: ["ct", "me", "ma", "nh", "nj", "ny", "pa", "ri", "vt"],
  midwest: ["il", "in", "ia", "ks", "mi", "mn", "mo", "ne", "nd", "oh", "sd", "wi"],
  south: ["al", "ar", "de", "dc", "fl", "ga", "ky", "la", "md", "ms", "nc", "ok", "sc", "tn", "tx", "va", "wv"],
  west: ["ak", "az", "ca", "co", "hi", "id", "mt", "nv", "nm", "or", "ut", "wa", "wy"],
};
export const US_REGIONS = [
  "al", "ak", "az", "ar", "ca", "co", "ct", "de", "dc", "fl", "ga", "hi", "id",
  "il", "in", "ia", "ks", "ky", "la", "me", "md", "ma", "mi", "mn", "ms", "mo",
  "mt", "ne", "nv", "nh", "nj", "nm", "ny", "nc", "nd", "oh", "ok", "or", "pa",
  "ri", "sc", "sd", "tn", "tx", "ut", "vt", "va", "wa", "wv", "wi", "wy",
];

export const jobFixture: ScoredJob = {
  id: "abc123",
  source: "greenhouse",
  company: "Example Corp",
  title: "Mobile Team Lead",
  url: "https://example.com/1",
  locations: ["Tel Aviv"],
  remote: false,
  hybrid: false,
  description: "",
  lang: "en",
  country: "IL",
  track: "b_senior_em",
  score: 84,
  reasons: ["direct domain match"],
  flags: ["team_size_unspecified"],
};

export interface Call {
  url: string;
  method: string;
  body?: string;
}

interface Options {
  jobs?: ScoredJob[];
  sharedBoards?: { ats: string; ident: string; name: string }[];
  decisions?: Decision[];
  decisionNotes?: Record<string, string>;
  decisionSearchGate?: Promise<void> | null;
  boards?: number;
  syncBoards?: number;
  failSync?: boolean;
  syncGate?: Promise<void> | null;
  interests?: string[];
  regions?: string[];
  learning?: LearningResponse;
  state?: Partial<StateResponse>;
  failJobs?: boolean;
  failFeedback?: boolean;
  failDecisionSearch?: boolean;
  failCv?: boolean;
  failRegions?: boolean;
  failInterests?: boolean;
  failRemoteAbroad?: boolean;
  failConstraint?: boolean;
  failExport?: boolean;
  failImport?: boolean;
  regionsGate?: Promise<void> | null;
  interestsGate?: Promise<void> | null;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export const emptyLearning: LearningResponse = {
  applied: 0,
  skipped: 0,
  enoughLabels: false,
  tracks: [],
  suggestedMinScore: null,
  preferences: [],
  constraints: [],
  shadow: null,
};

function bodyOf(init?: RequestInit): Record<string, unknown> {
  try {
    return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * A stand-in for the API that keeps the state a real one would: decisions hide
 * postings, undo puts them back, a profile write changes what /api/state
 * returns, and the threshold filters the list. Tests flip failure switches or
 * hold the CV response mid-run.
 */
export function fakeServer(options: Options = {}) {
  const server = {
    syncGate: options.syncGate ?? (null as Promise<void> | null),
    jobs: options.jobs ?? [jobFixture],
    decisions: options.decisions ?? [],
    decisionNotes: options.decisionNotes ?? {},
    decisionSearchGate: options.decisionSearchGate ?? null,
    state: {
      ...stateFixture,
      boards: options.boards ?? stateFixture.boards,
      interests: options.interests ?? stateFixture.interests,
      regions: options.regions ?? stateFixture.regions,
      ...options.state,
    } as StateResponse,
    learning: options.learning ?? emptyLearning,
    failJobs: options.failJobs ?? false,
    failFeedback: options.failFeedback ?? false,
    failDecisionSearch: options.failDecisionSearch ?? false,
    failCv: options.failCv ?? false,
    failRegions: options.failRegions ?? false,
    failInterests: options.failInterests ?? false,
    failRemoteAbroad: options.failRemoteAbroad ?? false,
    failConstraint: options.failConstraint ?? false,
    failExport: options.failExport ?? false,
    failImport: options.failImport ?? false,
    regionsGate: options.regionsGate ?? null,
    interestsGate: options.interestsGate ?? null,
    cvGate: null as Promise<void> | null,
    sharedBoards: options.sharedBoards ?? [],
    syncBoards: options.syncBoards,
    failSync: options.failSync ?? false,
    calls: [] as Call[],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      server.calls.push({ url, method, body: init?.body ? String(init.body) : undefined });

      if (url.includes("/api/state")) return json(server.state);
      if (url.includes("/api/companies/sync")) {
        if (server.syncGate) await server.syncGate;
        if (server.failSync) throw new Error("offline");
        if (server.syncBoards !== undefined) {
          const added = Math.max(0, server.syncBoards - server.state.boards);
          server.state = { ...server.state, boards: server.syncBoards };
          return json({ boards: server.syncBoards, updated: true, added });
        }
        if (server.sharedBoards.length) {
          const boards = Math.max(server.state.boards, server.sharedBoards.length);
          const added = Math.max(0, boards - server.state.boards);
          server.state = { ...server.state, boards };
          return json({ boards, updated: true, added });
        }
        return json({ boards: server.state.boards, reason: "no index" });
      }
      if (url.includes("/api/companies")) {
        return json({ payload: null, signature: null });
      }
      if (url.includes("/api/reset")) return json({ ok: true });
      if (url.includes("/api/export")) {
        if (server.failExport) throw new Error("");
        return new Response(new Blob(["zip"], { type: "application/zip" }), {
          status: 200,
          headers: { "content-type": "application/zip" },
        });
      }
      if (url.includes("/api/import")) {
        if (server.failImport) throw new Error("");
        return json({ ok: true });
      }

      if (url.includes("/api/jobs")) {
        if (server.failJobs) throw new Error("offline");
        const params = new URL(url, "http://localhost").searchParams;
        const min = normalizeMinDisplayScore(params.get("min"));
        const query = (params.get("q") ?? "").toLowerCase();
        const remoteOnly = params.get("remote") === "1";
        const hybridOnly = params.get("hybrid") === "1";
        const decided = new Set(server.decisions.map((d) => d.jobId));
        const visible = server.jobs
          .filter(
            (job) =>
              job.score >= min &&
              !decided.has(job.id) &&
              ((!remoteOnly && !hybridOnly) ||
                (remoteOnly && job.remote) ||
                (hybridOnly && job.hybrid)) &&
              (!query ||
                job.title.toLowerCase().includes(query) ||
                job.company.toLowerCase().includes(query)),
          )
          .sort((a, b) => b.score - a.score);
        return json({ jobs: visible, total: visible.length, postings: 1726 });
      }

      if (url.includes("/api/decisions")) {
        const params = new URL(url, "http://localhost").searchParams;
        const query = normalizeDecisionQuery(params.get("q") ?? "");
        if (!query) return json({ decisions: server.decisions });
        if (server.failDecisionSearch) return json({ error: "offline" }, 500);
        if (server.decisionSearchGate) await server.decisionSearchGate;
        const rows = server.decisions.map((entry) => {
          const job = server.jobs.find((candidate) => candidate.id === entry.jobId);
          return {
            ...entry,
            note: server.decisionNotes[entry.jobId],
            locations: job?.locations ?? [],
            description: job?.description ?? "",
          };
        });
        return json({ decisions: searchDecisions(rows, query) });
      }

      if (url.includes("/api/settings")) {
        if (method === "POST") {
          const body = bodyOf(init);
        }
        return json({
          provider: null,
          model: null,
          searchProvider: null,
          hasLlmKey: false,
          hasSearchKey: false,
          googleCx: null,
        });
      }

      if (url.includes("/api/learning/constraint")) {
        if (server.failConstraint) return json({ error: "no" }, 500);
        const body = bodyOf(init) as { id?: string; status?: "confirmed" | "rejected" };
        server.learning = {
          ...server.learning,
          constraints: server.learning.constraints.map((constraint) =>
            constraint.id === body.id && body.status
              ? { ...constraint, status: body.status }
              : constraint,
          ),
        };
        return json({ ok: true });
      }

      if (url.includes("/api/learning")) return json(server.learning);

      if (url.includes("/api/cv")) {
        if (server.cvGate) await server.cvGate;
        if (server.failCv) return json({ error: "could not read that file" }, 400);
        const name = new URL(url, "http://localhost").searchParams.get("name") ?? "cv.pdf";
        server.state = {
          ...server.state,
          profile: server.state.profile
            ? { ...server.state.profile, cvFile: name, years: 19, managementYears: 9 }
            : null,
        };
        return json({
          profile: {
            name: "",
            headline: "",
            years: 19,
            managementYears: 9,
            domains: [],
            stack: [],
          },
          characters: 1000,
        });
      }

      if (url.includes("/api/field")) {
        const body = bodyOf(init);
        const field = String(body.field ?? "");
        const also = Array.isArray(body.also) ? body.also.map(String) : [];
        server.state = {
          ...server.state,
          profile: server.state.profile
            ? { ...server.state.profile, field, alsoFields: also }
            : null,
        };
        return json({ field, also });
      }

      if (url.includes("/api/market")) {
        const market = String(bodyOf(init).market ?? "");
        const currency = market === "il" ? "ILS" : "USD";
        server.state = {
          ...server.state,
          market: {
            country: market.toUpperCase(),
            currency,
            period: market === "us" ? "year" : "month",
            regions:
              market === "il"
                ? ["center", "north", "south", "jerusalem"]
                : market === "us"
                  ? US_REGIONS
                  : [],
            groups: market === "us" ? US_GROUPS : {},
            labels: market === "il" ? IL_LABELS : market === "us" ? US_LABELS : {},
          },
        };
        return json({ market: server.state.market });
      }

      if (url.includes("/api/remote-abroad")) {
        if (server.failRemoteAbroad) {
          return json({ error: "could not save remote preference" }, 500);
        }
        const remoteAbroad = Boolean(bodyOf(init).remoteAbroad);
        server.state = { ...server.state, remoteAbroad };
        return json({ remoteAbroad });
      }

      if (url.includes("/api/regions")) {
        if (server.regionsGate) await server.regionsGate;
        if (server.failRegions) return json({ error: "could not save regions" }, 500);
        const allowed = new Set(server.state.market?.regions ?? []);
        const groups = server.state.market?.groups ?? {};
        const wanted = (bodyOf(init).regions ?? []) as string[];
        const regions: string[] = [];
        for (const key of wanted) {
          if (allowed.has(key) && !regions.includes(key)) regions.push(key);
          else if (!allowed.has(key)) {
            for (const child of groups[key] ?? []) {
              if (allowed.has(child) && !regions.includes(child)) regions.push(child);
            }
          }
        }
        server.state = { ...server.state, regions };
        return json({ regions });
      }

      if (url.includes("/api/interests")) {
        if (server.interestsGate) await server.interestsGate;
        if (server.failInterests) return json({ error: "could not save interests" }, 500);
        const interests = (bodyOf(init).interests ?? []) as string[];
        server.state = { ...server.state, interests };
        return json({ interests });
      }

      if (url.includes("/api/feedback")) {
        if (server.failFeedback) return json({ error: "no" }, 500);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          jobId: string;
          label: Stage;
          note?: string;
        };
        const job = server.jobs.find((entry) => entry.id === body.jobId);
        server.decisions = [
          {
            jobId: body.jobId,
            label: body.label,
            company: job?.company ?? "",
            title: job?.title ?? "",
            at: new Date().toISOString(),
          },
          ...server.decisions.filter((entry) => entry.jobId !== body.jobId),
        ];
        return json({ ok: true });
      }

      if (url.includes("/api/undo")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { jobId?: string; all?: boolean };
        if (body.all) server.decisions = [];
        else server.decisions = server.decisions.filter((entry) => entry.jobId !== body.jobId);
        return json({ ok: true });
      }

      return json({ ok: true });
    }),
  );

  return server;
}
