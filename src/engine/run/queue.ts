/**
 * A queue with a ceiling.
 *
 * The sweep produces boards faster than a model can score them, so an unbounded
 * array is a memory leak with extra steps. `push` waits when the queue is full,
 * which slows the producer down instead of growing the backlog.
 */
export class BoundedQueue<T> {
  private readonly items: T[] = [];
  private readonly capacity: number;
  private waiting: (() => void)[] = [];
  private closed = false;

  constructor(capacity: number) {
    if (capacity < 1) throw new Error("a queue needs room for at least one item");
    this.capacity = capacity;
  }

  get size(): number {
    return this.items.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Adds an item, waiting while the queue is full. Returns false when closed. */
  async push(item: T): Promise<boolean> {
    while (this.items.length >= this.capacity && !this.closed) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    if (this.closed) return false;
    this.items.push(item);
    return true;
  }

  /** The next item, or undefined once the queue is closed and empty. */
  async take(): Promise<T | undefined> {
    for (;;) {
      const item = this.items.shift();
      if (item !== undefined) {
        // One slot freed: let a waiting producer continue.
        this.waiting.shift()?.();
        return item;
      }
      if (this.closed) return undefined;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }

  /** No more items will be added. Pending takes resolve undefined. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

/** Errors that are worth another attempt: rate limits, server faults, network. */
export function isRetryable(error: unknown): boolean {
  const status = Number(
    String((error as { status?: unknown })?.status ?? "").match(/^\d+$/)?.[0] ?? 0,
  );
  if (status === 429 || (status >= 500 && status < 600)) return true;
  const message = String((error as Error)?.message ?? "").toLowerCase();
  return /timeout|timed out|failed to fetch|network|econnreset|socket hang up/.test(
    message,
  );
}

export interface RetryOptions {
  attempts?: number;
  /** Base delay; doubled per attempt with jitter. */
  baseMs?: number;
  signal?: AbortSignal | null;
  onRetry?: (error: unknown, attempt: number, waitMs: number) => void;
}

/**
 * Runs `fn`, retrying transient failures with exponential backoff.
 *
 * A permanent failure (a 404, a bad key) is thrown at once: retrying it only
 * wastes the run's time. The signal is honoured during the wait.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const base = Math.max(1, options.baseMs ?? 400);
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (options.signal?.aborted) throw new DOMException("aborted", "AbortError");
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) throw error;
      const wait = Math.round(base * 2 ** (attempt - 1) * (0.8 + Math.random() * 0.4));
      options.onRetry?.(error, attempt, wait);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, wait);
        options.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new DOMException("aborted", "AbortError"));
          },
          { once: true },
        );
      });
    }
  }

  throw lastError;
}
