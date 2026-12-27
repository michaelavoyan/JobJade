import { anySignal, env, getRunSignal, numEnv } from "../util.ts";
import { HttpError, keyForUrl, retryAfterMs, scheduler } from "../concurrency.ts";
import { getJson } from "./types.ts";
import { marketHeader } from "../config.ts";

const TIMEOUT = 30_000;

function proxyError(res: Response, body: string): HttpError {
  return new HttpError(
    res.status,
    `ats proxy HTTP ${res.status}: ${body.slice(0, 200)}`,
    retryAfterMs(res.headers.get("retry-after")),
  );
}

/**
 * A queued ATS request must not spend its timeout waiting for a slot: the
 * timeout starts inside the scheduler task, while the queue itself is canceled
 * by the run signal.
 */
function scheduledAtsFetch(key: string, url: string, init: RequestInit): Promise<Response> {
  return scheduler.run(
    key,
    () => {
      const timeoutMs = Math.max(1, numEnv("ATS_TIMEOUT_MS", TIMEOUT));
      return fetch(url, {
        ...init,
        signal: anySignal(AbortSignal.timeout(timeoutMs), getRunSignal()),
      });
    },
    getRunSignal(),
  );
}

/**
 * JSON from an ATS that may not allow browser origins. On the site the Worker
 * route forwards an allowlisted host; in Node the request goes direct.
 */
export async function atsJson(
  url: string,
  headers: Record<string, string> = {},
): Promise<unknown> {
  if (!env("ATS_PROXY")) return getJson(url, headers);

  const key = keyForUrl(url);
  const res = await scheduledAtsFetch(key, `/api/ats?url=${encodeURIComponent(url)}`, {
    headers: marketHeader(),
  });
  if (!res.ok) throw proxyError(res, await res.text());
  return res.json();
}

/** HTML from a discovery page; the Worker relays bounded HTML, providers parse it. */
export async function atsText(url: string): Promise<string> {
  const key = keyForUrl(url);
  if (!env("ATS_PROXY")) {
    const res = await scheduledAtsFetch(key, url, {
      headers: { accept: "text/html", "user-agent": "JobJade/0.1" },
      redirect: "manual",
    });
    if (!res.ok) {
      throw new HttpError(
        res.status,
        `HTTP ${res.status} ${res.statusText}`,
        retryAfterMs(res.headers.get("retry-after")),
      );
    }
    return res.text();
  }
  const res = await scheduledAtsFetch(key, `/api/ats?url=${encodeURIComponent(url)}`, {
    headers: { accept: "text/html", ...marketHeader() },
  });
  if (!res.ok) throw proxyError(res, await res.text());
  return res.text();
}

/** The same route for an endpoint that only answers POST, such as Workday. */
export async function atsPost(url: string, body: unknown): Promise<unknown> {
  const key = keyForUrl(url);
  if (!env("ATS_PROXY")) {
    const res = await scheduledAtsFetch(key, url, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "JobJade/0.1",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new HttpError(
        res.status,
        `HTTP ${res.status} ${res.statusText}`,
        retryAfterMs(res.headers.get("retry-after")),
      );
    }
    return res.json();
  }

  const res = await scheduledAtsFetch(key, `/api/ats?url=${encodeURIComponent(url)}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...marketHeader() },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw proxyError(res, await res.text());
  return res.json();
}
