import { create } from "zustand";
import type { RunSummary } from "../../shared/api.ts";

export type RunStatus = "idle" | "running" | "failed";

export interface RunProgress {
  stage: "directory" | "collect" | "score";
  done: number;
  total: number;
  found?: number;
  postings?: number;
}

/** What the run is doing, so the page-level panel can name it. */
export type RunPhase = "scan" | "search" | "follow";

/** What the engine reports as it works. */
export interface RunCounters {
  companies: number;
  postings: number;
  scored: number;
}

interface RunStore {
  status: RunStatus;
  /** When the current run started, for a ticking elapsed time. */
  startedAt: number | null;
  /** The company sweep, while it runs. */
  progress: RunProgress | null;
  phase: RunPhase | null;
  /** The engine's current stage, by name. */
  stage: string | null;
  /** Newest company names found in the directory sweep, capped for display. */
  foundCompanies: string[];
  /** True only when the current scan has a registered early-search handler. */
  earlySearch: boolean;
  counters: RunCounters;
  /** The start label, then the last log line, then the outcome. */
  label: string;
  /** Recent engine log lines for the owner diagnostics panel. */
  logs: string[];
  summary: RunSummary | null;
  /** A failed connection or a non-zero exit, for the status line's styling. */
  kind: "bad" | null;
  start: (label: string) => void;
  setProgress: (value: RunProgress | null) => void;
  setPhase: (value: RunPhase | null) => void;
  setStage: (value: string | null) => void;
  addBatch: (value: { companies: number; postings: number; scored: number }) => void;
  addCompanies: (names: string[]) => void;
  setEarlySearch: (value: boolean) => void;
  log: (line: string) => void;
  finish: (message: string, summary: RunSummary | null, bad?: boolean) => void;
  fail: (message: string) => void;
}

/**
 * One run at a time, and its state belongs to the session rather than to a
 * query: a stream has a lifecycle, a single consumer and no cache.
 */
export const useRunStore = create<RunStore>((set) => ({
  status: "idle",
  startedAt: null,
  progress: null,
  phase: null,
  stage: null,
  foundCompanies: [],
  earlySearch: false,
  counters: { companies: 0, postings: 0, scored: 0 },
  label: "",
  logs: [],
  summary: null,
  kind: null,
  start: (label) =>
    set({
      status: "running",
      label,
      logs: [],
      summary: null,
      kind: null,
      progress: null,
      stage: null,
      foundCompanies: [],
      earlySearch: false,
      startedAt: Date.now(),
      counters: { companies: 0, postings: 0, scored: 0 },
    }),
  setProgress: (value) => set({ progress: value }),
  setPhase: (value) => set({ phase: value }),
  setStage: (value) => set({ stage: value }),
  addBatch: (value) =>
    set((state) => ({
      counters: {
        companies: state.counters.companies + value.companies,
        postings: state.counters.postings + value.postings,
        scored: state.counters.scored + value.scored,
      },
    })),
  setEarlySearch: (value) => set({ earlySearch: value }),
  addCompanies: (names) =>
    set((state) => {
      const clean = names
        .map((name) => String(name).trim().slice(0, 80))
        .filter(Boolean);
      if (!clean.length) return state;
      return {
        foundCompanies: Array.from(new Set([...state.foundCompanies, ...clean])).slice(-8),
      };
    }),
  log: (line) =>
    set((state) => ({
      label: line,
      logs: [...state.logs, line].slice(-200),
    })),
  finish: (message, summary, bad = false) =>
    set({
      status: "idle",
      label: message,
      summary,
      kind: bad ? "bad" : null,
      progress: null,
      phase: null,
      stage: null,
      earlySearch: false,
    }),
  fail: (message) =>
    set({
      status: "failed",
      label: message,
      summary: null,
      kind: "bad",
      progress: null,
      phase: null,
      stage: null,
      earlySearch: false,
    }),
}));
