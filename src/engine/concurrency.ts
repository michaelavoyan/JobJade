import { numEnv } from "./util.ts";
import { PROVIDER_SCHEDULERS, type ProviderSchedulerDescriptor } from "./provider-limits.ts";

/**
 * One queue for every outbound call, with a limit per destination.
 *
 * A single number cannot serve six ATS hosts, a model and directory probes:
 * the search API accepts more parallel calls than Workday, and one slow host
 * must not consume the slots the others could use. Each task therefore carries
 * a key (`search`, `llm`, `ats:<host>`), and each key has its own limit.
 *
 * Limits adapt: a 429 or 5xx halves the key's limit and pauses that key while
 * the rest of the queue keeps moving; a run of successes raises it again, up to
 * the key's maximum. A task is never dropped or reordered by the scheduler.
 */

export class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Seconds or an HTTP date, as `Retry-After` allows. */
export function retryAfterMs(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

export interface KeyLimit {
  start: number;
  min: number;
  max: number;
}

export interface SchedulerOptions {
  global?: number;
  limits?: Record<string, KeyLimit>;
}

const BASE_SCHEDULERS: readonly ProviderSchedulerDescriptor[] = [
  {
    key: "search",
    defaults: { start: 4, min: 1, max: 8 },
    env: { name: "SEARCH_CONCURRENCY", min: 1, max: 8 },
  },
  {
    key: "ats",
    defaults: { start: 10, min: 1, max: 16 },
    env: { name: "ATS_CONCURRENCY", min: 1, max: 16 },
  },
  {
    key: "llm",
    // No key-specific ceiling: the global cap is the real limit.
    defaults: { start: 4, min: 1, max: Number.POSITIVE_INFINITY },
    env: { name: "LLM_CONCURRENCY", min: 1, max: Number.POSITIVE_INFINITY, startMax: 32 },
  },
  {
    key: "company",
    defaults: { start: 20, min: 1, max: 40 },
    env: { name: "COMPANY_CONCURRENCY", min: 1, max: 40 },
  },
  { key: "directory", defaults: { start: 2, min: 1, max: 4 } },
  { key: "socrata", defaults: { start: 2, min: 1, max: 4 } },
  { key: "notify", defaults: { start: 1, min: 1, max: 1 } },
];

const ALL_SCHEDULERS: readonly ProviderSchedulerDescriptor[] = [
  ...BASE_SCHEDULERS,
  ...PROVIDER_SCHEDULERS,
];

function initialLimits(): Record<string, KeyLimit> {
  const limits: Record<string, KeyLimit> = {};
  for (const descriptor of ALL_SCHEDULERS) {
    limits[descriptor.key] = { ...descriptor.defaults };
  }
  return limits;
}

const HOST_KEY = "ats:";

/** The destination key for an HTTP URL. */
export function keyForUrl(raw: string): string {
  try {
    const host = new URL(raw, "https://localhost").hostname;
    if (!host) return "http";
    return `${HOST_KEY}${host}`;
  } catch {
    return "http";
  }
}

interface Task<T = unknown> {
  key: string;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal | null;
  aborted?: () => void;
}

interface KeyState {
  limit: number;
  success: number;
  pausedUntil: number;
  throttled: number;
  peak: number;
}

export interface SchedulerStats {
  key: string;
  limit: number;
  peak: number;
  throttled: number;
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

export class KeyedScheduler {
  // No global fuse by default: each key is bounded by its own limit and the
  // provider is the real ceiling. GLOBAL_CONCURRENCY can set a fuse.
  private global = Number.POSITIVE_INFINITY;
  private limits: Record<string, KeyLimit> = initialLimits();
  private queue: Task[] = [];
  private active = new Map<string, number>();
  private activeGlobal = 0;
  private states = new Map<string, KeyState>();
  private pumping = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  configure(options: SchedulerOptions = {}): void {
    if (options.global !== undefined) {
      this.global = options.global <= 0 ? Number.POSITIVE_INFINITY : Math.max(1, options.global);
    }
    if (options.limits) {
      for (const [key, value] of Object.entries(options.limits)) {
        const min = Math.max(1, Math.floor(value.min));
        const max = Math.max(min, Math.floor(value.max));
        this.limits[key] = {
          start: Math.min(max, Math.max(min, Math.floor(value.start))),
          min,
          max,
        };
      }
    }
  }

  /** Clear queue and counters; call at the start of a run. */
  reset(): void {
    for (const task of this.queue) task.reject(abortError());
    this.queue = [];
    this.active.clear();
    this.activeGlobal = 0;
    this.states.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  run<T>(key: string, task: () => Promise<T>, signal?: AbortSignal | null): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    return new Promise<T>((resolve, reject) => {
      const item: Task<T> = { key, run: task, resolve, reject, signal };
      if (signal) {
        item.aborted = () => {
          const index = this.queue.indexOf(item as Task);
          if (index >= 0) {
            this.queue.splice(index, 1);
            reject(abortError());
          }
        };
        signal.addEventListener("abort", item.aborted, { once: true });
      }
      this.queue.push(item as Task);
      this.pump();
    });
  }

  /** Run tasks with a key per item; results keep the input order. */
  map<T, R>(
    items: T[],
    key: (item: T, index: number) => string,
    task: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    return Promise.all(items.map((item, index) => this.run(key(item, index), () => task(item, index))));
  }

  /** Record an outcome for work the scheduler did not execute itself, such as a
   *  multi-request task that already knows its result. */
  report(key: string, outcome: "ok" | { status: number; retryAfterMs?: number }): void {
    if (outcome === "ok") {
      this.succeed(key);
      return;
    }
    this.fail(key, new HttpError(outcome.status, `HTTP ${outcome.status}`, outcome.retryAfterMs));
  }

  /** Reject queued tasks for a key prefix. In-flight tasks are left alone. */
  dropQueued(prefix: string): number {
    const keep: Task[] = [];
    let dropped = 0;
    for (const task of this.queue) {
      if (!task.key.startsWith(prefix)) {
        keep.push(task);
        continue;
      }
      if (task.aborted && task.signal) task.signal.removeEventListener("abort", task.aborted);
      task.reject(abortError());
      dropped++;
    }
    this.queue = keep;
    return dropped;
  }

  stats(): SchedulerStats[] {
    const keys = new Set([...this.states.keys(), ...this.limitsForActive()]);
    return [...keys].sort().map((key) => {
      const state = this.states.get(key);
      return {
        key,
        limit: state?.limit ?? this.limitFor(key).start,
        peak: state?.peak ?? 0,
        throttled: state?.throttled ?? 0,
      };
    });
  }

  private limitsForActive(): string[] {
    return [...this.active.keys()];
  }

  private limitFor(key: string): KeyLimit {
    if (this.limits[key]) return this.limits[key];
    if (key.startsWith(HOST_KEY)) {
      const host = key.slice(HOST_KEY.length).toLowerCase();
      const provider = PROVIDER_SCHEDULERS.find((entry) => entry.matchesHost?.(host));
      if (provider && this.limits[provider.key]) return this.limits[provider.key];
    }
    return this.limits.ats;
  }

  private state(key: string): KeyState {
    let state = this.states.get(key);
    if (!state) {
      state = { limit: this.limitFor(key).start, success: 0, pausedUntil: 0, throttled: 0, peak: 0 };
      this.states.set(key, state);
    }
    return state;
  }

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.activeGlobal < this.global) {
        const now = Date.now();
        let chosen = -1;
        let nextPause = Number.POSITIVE_INFINITY;
        for (let i = 0; i < this.queue.length; i++) {
          const task = this.queue[i];
          const state = this.state(task.key);
          if (state.pausedUntil > now) {
            nextPause = Math.min(nextPause, state.pausedUntil);
            continue;
          }
          if ((this.active.get(task.key) ?? 0) >= state.limit) continue;
          chosen = i;
          break;
        }
        if (chosen === -1) {
          if (Number.isFinite(nextPause) && !this.timer) {
            this.timer = setTimeout(() => {
              this.timer = null;
              this.pump();
            }, Math.max(5, nextPause - now));
          }
          return;
        }
        const [task] = this.queue.splice(chosen, 1);
        this.start(task);
      }
    } finally {
      this.pumping = false;
    }
  }

  private start(task: Task): void {
    const state = this.state(task.key);
    this.active.set(task.key, (this.active.get(task.key) ?? 0) + 1);
    this.activeGlobal++;
    state.peak = Math.max(state.peak, this.active.get(task.key) ?? 0);

    task
      .run()
      .then((value) => {
        this.succeed(task.key);
        task.resolve(value);
      })
      .catch((error) => {
        this.fail(task.key, error);
        task.reject(error);
      })
      .finally(() => {
        if (task.aborted && task.signal) task.signal.removeEventListener("abort", task.aborted);
        this.active.set(task.key, Math.max(0, (this.active.get(task.key) ?? 1) - 1));
        this.activeGlobal = Math.max(0, this.activeGlobal - 1);
        this.pump();
      });
  }

  private succeed(key: string): void {
    const state = this.state(key);
    state.success++;
    // Slow start: one more call every few successes, up to the key's ceiling.
    // The global cap remains the real ceiling for model requests.
    if (state.success >= 5 && state.limit < this.limitFor(key).max) {
      state.limit++;
      state.success = 0;
    }
  }

  private fail(key: string, error: unknown): void {
    const status = error instanceof HttpError
      ? error.status
      : Number(String((error as Error)?.message ?? "").match(/\b(?:HTTP\s*)?(429|5\d\d)\b/)?.[1] ?? 0);
    if (status !== 429 && !(status >= 500 && status < 600)) return;

    const state = this.state(key);
    state.throttled++;
    state.limit = Math.max(this.limitFor(key).min, Math.floor(state.limit / 2));
    state.success = 0;
    const wait =
      error instanceof HttpError && error.retryAfterMs !== undefined
        ? error.retryAfterMs
        : Math.min(30_000, 500 * 2 ** Math.min(state.throttled - 1, 6));
    state.pausedUntil = Date.now() + wait;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pump();
  }
}

export const scheduler = new KeyedScheduler();

/** Read the per-destination limits and clear the previous run's state. */
export function configureScheduler(): void {
  const clamp = (name: string, def: number, min: number, max: number) =>
    Math.min(max, Math.max(min, numEnv(name, def)));

  scheduler.reset();
  const global = numEnv("GLOBAL_CONCURRENCY", 0);
  const formats = (descriptor: ProviderSchedulerDescriptor): KeyLimit => {
    if (!descriptor.env) return { ...descriptor.defaults };
    const { name, min, max, startMax } = descriptor.env;
    const start = clamp(name, descriptor.defaults.start, min, startMax ?? max);
    return { start, min, max };
  };
  const limits: Record<string, KeyLimit> = {};
  for (const descriptor of ALL_SCHEDULERS) {
    limits[descriptor.key] = formats(descriptor);
  }
  scheduler.configure({
    // 0 or unset means no fuse; a positive value is the cap.
    global: global > 0 ? global : Number.POSITIVE_INFINITY,
    limits,
  });
}
