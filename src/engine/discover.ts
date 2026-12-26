import type { Company } from "./config.ts";
import { getRunSignal } from "./util.ts";
import { keyForUrl, scheduler } from "./concurrency.ts";
import { parseWorkdaySlug } from "./boards.ts";

interface Detection {
  company: Company;
  note?: string;
}

/**
 * Turns a careers page URL into something the directory can store.
 * Only the four ATSs with public JSON endpoints are supported by design —
 * portals like AllJobs have no API and are not scraped here.
 */
export async function detect(url: string, name?: string): Promise<Detection> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`not a URL: ${url}`);
  }
  const host = u.hostname.replace(/^www\./, "");
  const seg = u.pathname.split("/").filter(Boolean);

  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") {
    return { company: { name: name ?? seg[0], source: "greenhouse", slug: seg[0] } };
  }
  if (host === "jobs.lever.co") {
    return { company: { name: name ?? seg[0], source: "lever", slug: seg[0] } };
  }
  if (host === "jobs.ashbyhq.com") {
    return { company: { name: name ?? seg[0], source: "ashby", slug: seg[0] } };
  }
  if (host.endsWith(".myworkdayjobs.com")) {
    const workdayHost = host.match(/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/)?.[0];
    if (!workdayHost) throw new Error("not a Workday career-site host");
    const site = /^[a-z]{2}-[A-Z]{2}$/.test(seg[0] ?? "") ? seg[1] : seg[0];
    if (!site) throw new Error("could not find a Workday career site in that URL");
    const parsed = parseWorkdaySlug(`${workdayHost}/${site}`);
    if (!parsed) throw new Error("invalid Workday career-site path");
    return {
      company: {
        name: name ?? parsed.tenant,
        source: "workday",
        slug: `${parsed.host}/${parsed.site}`,
      },
    };
  }
  if (host === "comeet.com" || host.endsWith(".comeet.com")) {
    if (u.protocol !== "https:") throw new Error("Comeet detection requires an https URL");
    // UIDs look like 72.006 or 5A.00A, so letters and digits both appear.
    const uid = (u.pathname.match(/\/([A-Z0-9]{1,4}\.[A-Z0-9]{3})\b/i) ?? [])[1];
    if (!uid) throw new Error("could not find a Comeet company UID in that URL");

    const token = await findComeetToken(url);
    if (!token) {
      throw new Error(
        `found Comeet UID ${uid} but no public token on the page. ` +
          "Open the careers page, view source, and search for 'token=' — then add it with npm run boards -- add.",
      );
    }
    return {
      company: { name: name ?? `comeet-${uid}`, source: "comeet", uid, token },
      note: "token scraped from the careers page; verify it still works",
    };
  }

  throw new Error(
    `unsupported host: ${host}. Supported: boards.greenhouse.io, jobs.lever.co, jobs.ashbyhq.com, comeet.com, *.comeet.com`,
  );
}

async function findComeetToken(pageUrl: string): Promise<string | undefined> {
  try {
    const res = await scheduler.run(
      keyForUrl(pageUrl),
      () =>
        fetch(pageUrl, {
          headers: { "user-agent": "JobJade/0.1" },
          redirect: "manual",
          signal: AbortSignal.timeout(20_000),
        }),
      getRunSignal(),
    );
    if (!res.ok || (res.status >= 300 && res.status < 400)) return undefined;
    const html = await res.text();
    const direct = html.match(/positions\?token=([A-Za-z0-9_-]{6,})/);
    if (direct) return direct[1];
    const quoted = html.match(/["']token["']\s*:\s*["']([A-Za-z0-9_-]{6,})["']/);
    return quoted?.[1];
  } catch {
    return undefined;
  }
}
