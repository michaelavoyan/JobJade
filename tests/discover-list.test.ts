import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverFromList } from "../src/engine/discover-list.ts";
import { sameCompany, slugCandidates } from "../src/engine/company-name.ts";
import { envObject } from "../src/engine/util.ts";
import { attemptedNames, listBoards, open, recordAttempts, upsertBoards } from "../src/storage/db.ts";
import { runCompanyListDiscovery } from "../src/engine/discover-run.ts";
import { wikipediaCategoryNames } from "../src/engine/company-list.ts";

const response = (data: unknown, status = 200): Response =>
  new Response(typeof data === "string" ? data : JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

test("slugs are derived from the name and its meaningful words", () => {
  const slugs = slugCandidates("Example Name Software Technologies Ltd");
  assert.ok(slugs.includes("examplename"), "legal and category words are stripped");
  assert.ok(!slugs.some((s) => s.includes("ltd")));
  assert.ok(slugs.length <= 4, "a handful of candidates, not a combinatorial explosion");
  assert.ok(
    slugCandidates("Example Name Ltd", "example.co.il").includes("example"),
    "the site's own label is a candidate too",
  );
});

test("a company is only accepted when the board names it", () => {
  assert.equal(sameCompany("Example", "Example.com Ltd"), true);
  assert.equal(sameCompany("Alpha", "Beta"), false);
  assert.equal(sameCompany("Acme", ""), false);
});

test("only verified boards with roles are returned", async () => {
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.includes("wikipedia.org")) {
      return response({
        query: { categorymembers: [{ title: "Acme" }, { title: "Beta" }, { title: "Gamma" }] },
      });
    }
    if (url.includes("boards-api.greenhouse.io/v1/boards/acme/jobs")) {
      return response({ jobs: [{}, {}] });
    }
    if (url.includes("boards-api.greenhouse.io/v1/boards/acme")) {
      return response({ name: "Acme Ltd" });
    }
    if (url.includes("api.ashbyhq.com") && url.includes("/gamma")) {
      return response({ jobs: [{}] });
    }
    if (url.includes("jobs.ashbyhq.com/gamma")) {
      return response("<html><title>Another Company Jobs</title></html>");
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const result = await discoverFromList({ fetchFn, categories: ["Category:Test"], loadCategoryNames: wikipediaCategoryNames });
  assert.equal(result.probed, 3);
  assert.equal(result.hits.length, 1);
  assert.deepEqual(result.hits[0], {
    name: "Acme Ltd",
    source: "greenhouse",
    ident: "acme",
    openRoles: 2,
  });
});

test("an explicit list is probed without reading Wikipedia", async () => {
  const calls: string[] = [];
  const fetchFn = (async (input: string) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("api.smartrecruiters.com/v1/companies/acme/postings")) {
      return response({ totalFound: 3, content: [{ company: { name: "Acme Ltd" } }] });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const result = await discoverFromList({ names: ["Acme"], fetchFn });
  assert.equal(result.names, 1);
  assert.equal(result.probed, 1);
  assert.deepEqual(result.hits, [
    { name: "Acme Ltd", source: "smartrecruiters", ident: "acme", openRoles: 3 },
  ]);
  assert.ok(!calls.some((url) => url.includes("wikipedia.org")));
});

test("HiBob is accepted only for the company it names", async () => {
  const hibob = (async (input: string) => {
    const url = String(input);
    if (url.includes("example.careers.hibob.com/api/job-ad")) {
      return response({ jobAdDetails: [{}, {}] });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const bob = await discoverFromList({ names: ["Example"], fetchFn: hibob });
  assert.deepEqual(bob.hits, [
    { name: "Example", source: "hibob", ident: "example", openRoles: 2 },
  ]);

  const mismatch = await discoverFromList({ names: ["Another Company"], fetchFn: hibob });
  assert.equal(mismatch.hits.length, 0, "the tenant is the name or it is not accepted");
});

test("HiBob accepts a near-slug tenant when the careers page names the company", async () => {
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.endsWith("/api/job-ad")) return response({ jobAdDetails: [{}, {}] });
    if (url === "https://exampleco.careers.hibob.com/") {
      return new Response("<html><head><title>Example Co Careers</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const result = await discoverFromList({
    names: ["Example Co Software Technologies International Ltd"],
    fetchFn,
  });
  assert.deepEqual(result.hits, [
    { name: "Example Co Software Technologies International Ltd", source: "hibob", ident: "exampleco", openRoles: 2 },
  ]);
});

test("HiBob rejects a near-slug tenant when the page title does not match", async () => {
  for (const title of ["Another Company Careers", undefined]) {
    const fetchFn = (async (input: string) => {
      const url = String(input);
      if (url.endsWith("/api/job-ad")) return response({ jobAdDetails: [{}, {}] });
      if (url.endsWith(".careers.hibob.com/") && title) {
        return new Response(`<html><head><title>${title}</title></head></html>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return response({ status: 404 }, 404);
    }) as unknown as typeof fetch;
    const result = await discoverFromList({
      names: ["Example Co Software Technologies International Ltd"],
      fetchFn,
    });
    assert.equal(result.hits.length, 0, `rejected title: ${title ?? "missing"}`);
  }
});

test("HiBob near-slug title verification works through the ATS proxy in the web path", async () => {
  const env = envObject();
  const savedProxy = env.ATS_PROXY;
  const realFetch = globalThis.fetch;
  const proxied: string[] = [];
  env.ATS_PROXY = "1";
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (!url.startsWith("/api/ats?url=")) return response({ status: 404 }, 404);
    const target = decodeURIComponent(url.slice("/api/ats?url=".length));
    proxied.push(target);
    if (target.endsWith("/api/job-ad")) return response({ jobAdDetails: [{}, {}] });
    if (target === "https://exampleco.careers.hibob.com/") {
      return new Response("<html><head><title>Example Co Careers</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return response({ status: 404 }, 404);
  }) as typeof fetch;
  try {
    const result = await discoverFromList({
      names: ["Example Co Software Technologies International Ltd"],
      fetchFn: (async () => response({ status: 404 }, 404)) as unknown as typeof fetch,
    });
    assert.deepEqual(result.hits, [
      { name: "Example Co Software Technologies International Ltd", source: "hibob", ident: "exampleco", openRoles: 2 },
    ]);
    assert.ok(proxied.includes("https://exampleco.careers.hibob.com/"));
  } finally {
    globalThis.fetch = realFetch;
    if (savedProxy === undefined) delete env.ATS_PROXY;
    else env.ATS_PROXY = savedProxy;
  }
});

test("Lever and Ashby title verification stays direct in browser mode", async () => {
  const env = envObject();
  const savedProxy = env.ATS_PROXY;
  const realFetch = globalThis.fetch;
  const proxied: string[] = [];
  env.ATS_PROXY = "1";
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.startsWith("/api/ats")) proxied.push(url);
    return response({ status: 404 }, 404);
  }) as typeof fetch;
  const company = "Example Co Software Technologies International Ltd";
  const leverFetch = (async (input: string) => {
    const url = String(input);
    if (url.includes("api.lever.co/v0/postings/exampleco")) {
      return response([{ text: "Engineering Manager", categories: { location: "Tel Aviv" } }]);
    }
    if (url === "https://jobs.lever.co/exampleco") {
      return new Response("<html><head><title>Example Co Careers</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;
  const ashbyFetch = (async (input: string) => {
    const url = String(input);
    if (url.includes("api.ashbyhq.com") && url.includes("exampleco")) {
      return response({ jobs: [{ title: "Engineering Manager", location: "Tel Aviv" }] });
    }
    if (url === "https://jobs.ashbyhq.com/exampleco") {
      return new Response("<html><head><title>Example Co Careers</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;
  try {
    const lever = await discoverFromList({ names: [company], fetchFn: leverFetch });
    assert.equal(lever.hits[0]?.source, "lever");
    assert.equal(lever.hits[0]?.ident, "exampleco");

    const ashby = await discoverFromList({ names: [company], fetchFn: ashbyFetch });
    assert.equal(ashby.hits[0]?.source, "ashby");
    assert.equal(ashby.hits[0]?.ident, "exampleco");
    assert.deepEqual(proxied, [], "CORS-readable Lever/Ashby pages bypass /api/ats");
  } finally {
    globalThis.fetch = realFetch;
    if (savedProxy === undefined) delete env.ATS_PROXY;
    else env.ATS_PROXY = savedProxy;
  }
});

test("companies already in the directory are not probed again", async () => {
  let probes = 0;
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.includes("wikipedia.org")) {
      return response({ query: { categorymembers: [{ title: "Acme" }, { title: "Beta" }] } });
    }
    probes++;
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const result = await discoverFromList({
    fetchFn,
    categories: ["Category:Test"],
    loadCategoryNames: wikipediaCategoryNames,
    known: new Set(["acme"]),
  });
  assert.equal(result.probed, 1);
  assert.equal(result.names, 2, "the list still reports its size");
  assert.ok(probes > 0);
});

test("the limit caps how many companies are checked", async () => {
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.includes("wikipedia.org")) {
      return response({
        query: { categorymembers: [{ title: "A" }, { title: "B" }, { title: "C" }] },
      });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const result = await discoverFromList({ fetchFn, categories: ["Category:Test"], limit: 2, loadCategoryNames: wikipediaCategoryNames });
  assert.equal(result.probed, 2);
});

test("a failing probe is reported, not fatal", async () => {
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.includes("wikipedia.org")) {
      return response({ query: { categorymembers: [{ title: "Acme" }] } });
    }
    if (url.includes("boards-api.greenhouse.io/v1/boards/acme")) {
      return response({ name: "Acme" });
    }
    if (url.includes("jobs?content=false")) throw new Error("socket hang up");
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const result = await discoverFromList({ fetchFn, categories: ["Category:Test"], loadCategoryNames: wikipediaCategoryNames });
  assert.equal(result.hits.length, 0);
});

test("a refused list is reported instead of looking empty", async () => {
  const fetchFn = (async (input: string) => {
    if (String(input).includes("wikipedia.org")) return response({}, 429);
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  const result = await discoverFromList({
    fetchFn,
    categories: ["Category:One", "Category:Two"],
    loadCategoryNames: wikipediaCategoryNames,
  });
  assert.equal(result.names, 0);
  assert.equal(result.probed, 0);
  assert.equal(result.errors.length, 2, "one error per refused category");
  assert.match(result.errors[0].message, /429/);
});

test("explicit names and categories merge with a category cap and dedupe", async () => {
  const fetchFn = (async (input: string) => {
    if (String(input).includes("wikipedia.org")) {
      return response({
        query: {
          categorymembers: [
            { title: "Alpha" },
            { title: "Beta" },
            { title: "Gamma" },
            { title: "Delta" },
          ],
        },
      });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;
  const capped = await discoverFromList({
    names: ["Alpha", "alpha", "Epsilon"],
    categories: ["Category:Example"],
    categoryLimit: 2,
    fetchFn,
    loadCategoryNames: wikipediaCategoryNames,
  });
  assert.deepEqual(capped.checked, ["Alpha", "Epsilon", "Beta", "Gamma"]);
  const none = await discoverFromList({
    names: ["Alpha"],
    categories: ["Category:Example"],
    categoryLimit: 0,
    fetchFn,
    loadCategoryNames: wikipediaCategoryNames,
  });
  assert.deepEqual(none.checked, ["Alpha"]);
});

test("onHit storage errors propagate instead of becoming probe errors", async () => {
  const fetchFn = (async (input: string) => {
    if (String(input).includes("example.careers.hibob.com/api/job-ad")) {
      return response({ jobAdDetails: [{}] });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;
  await assert.rejects(
    () =>
      discoverFromList({
        names: ["Example"],
        fetchFn,
        onHit: () => {
          throw new Error("disk full");
        },
      }),
    /disk full/,
  );
});

test("the list request identifies itself", async () => {
  const seen: Record<string, string> = {};
  const fetchFn = (async (input: string, init?: RequestInit) => {
    if (String(input).includes("wikipedia.org")) {
      Object.assign(seen, init?.headers ?? {});
      return response({ query: { categorymembers: [] } });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;

  await discoverFromList({ fetchFn, categories: ["Category:One"], loadCategoryNames: wikipediaCategoryNames });
  assert.match(String(seen["user-agent"] ?? ""), /JobJade/);
});

test("a probed name is remembered once, not once per run", () => {
  const db = open(":memory:");
  recordAttempts(db, ["Acme", "Beta"]);
  recordAttempts(db, ["Acme"]);
  assert.equal(attemptedNames(db).size, 2);
  assert.ok(attemptedNames(db).has("Acme"));
});


test("company-list discovery orchestration stores fresh boards and remembers attempts", async () => {
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "existing", name: "Existing Co" }]);
  recordAttempts(db, ["Old Co"]);
  let seenSkip: Set<string> | undefined;
  let seenKnown: Set<string> | undefined;
  const result = await runCompanyListDiscovery(db, {
    limit: 5,
    discover: async (options) => {
      seenSkip = options?.skip;
      seenKnown = options?.known;
      return {
        names: 3,
        probed: 2,
        hits: [
          { name: "Fresh Co", source: "lever", ident: "fresh", openRoles: 2 },
          { name: "Existing Co", source: "greenhouse", ident: "existing", openRoles: 4 },
        ],
        checked: ["Fresh Co", "Existing Co"],
        errors: [],
      };
    },
  });
  assert.equal(seenSkip?.has("oldco"), true, "attempted names are skipped");
  assert.equal(seenKnown?.has("existingco"), true, "known boards are skipped");
  assert.deepEqual(result.fresh.map((hit) => hit.name), ["Fresh Co"]);
  assert.equal(result.alreadyKnown, 1);
  assert.deepEqual(listBoards(db).map((board) => board.name).sort(), ["Existing Co", "Fresh Co"]);
  assert.deepEqual([...attemptedNames(db)].sort(), ["Existing Co", "Fresh Co", "Old Co"]);
});

test("handler failures wait for in-flight probes without calling handlers after failure", async () => {
  let releaseBeta = () => {};
  const betaGate = new Promise<void>((resolve) => {
    releaseBeta = resolve;
  });
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.includes("alpha.careers.hibob.com/api/job-ad")) return response({ jobAdDetails: [{}] });
    if (url.includes("beta.careers.hibob.com/api/job-ad")) {
      await betaGate;
      return response({ jobAdDetails: [{}] });
    }
    return response({ status: 404 }, 404);
  }) as unknown as typeof fetch;
  const events: string[] = [];
  let settled = false;
  const sweep = discoverFromList({
    names: ["Alpha", "Beta"],
    fetchFn,
    onHit: () => {
      events.push("hit");
      throw new Error("disk full");
    },
    onChecked: () => events.push("checked"),
    onProgress: () => events.push("progress"),
  });
  const observed = sweep.catch((error) => {
    settled = true;
    return error;
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(settled, false, "the sweep waits for other in-flight probes");
  releaseBeta();
  const error = await observed;
  assert.match((error as Error).message, /disk full/);
  assert.deepEqual(events, ["hit"], "no handler runs after the failure was recorded");
});

test("streamed boards are persisted before their attempts", async () => {
  const db = open(":memory:");
  let storedBeforeAttempts = false;
  const checked = ["Board Co", ...Array.from({ length: 24 }, (_, i) => `Other ${i}`)];
  await runCompanyListDiscovery(db, {
    limit: checked.length,
    discover: async (options) => {
      const hit = { name: "Board Co", source: "greenhouse", ident: "boardco", openRoles: 2 };
      options?.onHit?.(hit);
      for (const name of checked) options?.onChecked?.(name);
      storedBeforeAttempts =
        listBoards(db).some((board) => board.ident === "boardco") &&
        attemptedNames(db).size === 25;
      return { names: checked.length, probed: checked.length, hits: [hit], checked, errors: [] };
    },
  });
  assert.equal(storedBeforeAttempts, true, "boards flush before attempts are recorded");
});

test("failed company discoveries are retried after the TTL", async () => {
  const db = open(":memory:");
  recordAttempts(db, ["Stale Co", "Recent Co"]);
  db.prepare("UPDATE discovery_attempts SET at = ? WHERE name = ?").run(
    new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    "Stale Co",
  );
  let seenSkip: Set<string> | undefined;
  await runCompanyListDiscovery(db, {
    limit: 5,
    ttlDays: 7,
    discover: async (options) => {
      seenSkip = options?.skip;
      return { names: 0, probed: 0, hits: [], checked: [], errors: [] };
    },
  });
  assert.equal(seenSkip?.has("staleco"), false, "an old failed attempt is eligible again");
  assert.equal(seenSkip?.has("recentco"), true, "a recent attempt is still skipped");
});
