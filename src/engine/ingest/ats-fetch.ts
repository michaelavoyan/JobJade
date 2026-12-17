import { anySignal, env, getRunSignal } from "../util.ts";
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
 * JSON from an ATS that may not allow browser origins. On the site the Worker
 * route forwards an allowlisted host; in Node the request goes direct.
 */
export async function atsJson(
  url: string,
  headers: Record<string, string> = {},
): Promise<unknown> {
  if (!env("ATS_PROXY")) return getJson(url, headers);

  const key = keyForUrl(url);
  return scheduler.run(
    key,
    async () => {
      const res = await fetch(`/api/ats?url=${encodeURIComponent(url)}`, {
        headers: marketHeader(),
        signal: anySignal(AbortSignal.timeout(TIMEOUT), getRunSignal()),
      });
      if (!res.ok) throw proxyError(res, await res.text());
      return res.json();
    },
    getRunSignal(),
  );
}

/** The same route for an endpoint that only answers POST, such as Workday. */
export async function atsPost(url: string, body: unknown): Promise<unknown> {
  const key = keyForUrl(url);
  const signal = anySignal(AbortSignal.timeout(TIMEOUT), getRunSignal());

  if (!env("ATS_PROXY")) {
    return scheduler.run(
      key,
      async () => {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "user-agent": "JobJade/0.1",
          },
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) {
          throw new HttpError(
            res.status,
            `HTTP ${res.status} ${res.statusText}`,
            retryAfterMs(res.headers.get("retry-after")),
          );
        }
        return res.json();
      },
      getRunSignal(),
    );
  }

  return scheduler.run(
    key,
    async () => {
      const res = await fetch(`/api/ats?url=${encodeURIComponent(url)}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...marketHeader() },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw proxyError(res, await res.text());
      return res.json();
    },
    getRunSignal(),
  );
}
