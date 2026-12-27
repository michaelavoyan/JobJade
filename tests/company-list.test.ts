import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  ISRAEL_REGISTRY,
  israelHighTechCompanies,
  israelRegistryCompanies,
  israelRegistryMeta,
  usTechCompanies,
} from "../src/engine/company-list.ts";
import { setRunSignal, templatesDir } from "../src/engine/util.ts";

const US_COMPANY_CATEGORIES = (
  parse(readFileSync(join(templatesDir(), "market.us.yaml"), "utf8")) as {
    company_list_categories: string[];
  }
).company_list_categories;

function jwt(payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `eyJhbGciOiJIUzI1NiJ9.${body}.c2ln`;
}

const response = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

test("the site's anon key is read from its bundle on every call", async () => {
  const key = jwt({ role: "anon", ref: "example-project" });
  const requests: { url: string; headers: Headers }[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    if (url === "https://www.israelhightech.com/directory/") {
      return new Response('<script type="module" src="/assets/app.js"></script>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (url === "https://www.israelhightech.com/assets/app.js") {
      return new Response(`const notAKey="eyJhbGciOiJIUzI1NiJ9.${Buffer.from("{}").toString("base64url")}.x"; const k="${key}";`, {
        status: 200,
        headers: { "content-type": "text/javascript" },
      });
    }
    if (url.startsWith("https://example-project.supabase.co/rest/v1/companies")) {
      return response(
        JSON.stringify([
          { name: "Example Name", domain: "example.com" },
          { name: "Example Name", domain: null },
          { name: "", domain: null },
        ]),
      );
    }
    return response("{}", 404);
  }) as unknown as typeof fetch;

  const list = await israelHighTechCompanies(fetchFn);
  assert.deepEqual(list, [{ name: "Example Name", domain: "example.com" }]);
  assert.equal(requests.length, 3, "page, bundle, then the data");
  const data = requests[2];
  assert.match(data.url, /^https:\/\/example-project\.supabase\.co\//);
  assert.equal(data.headers.get("apikey"), key);
});

test("a bundle without an anon key fails clearly", async () => {
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.endsWith("/directory/")) {
      return new Response('<script type="module" src="/assets/app.js"></script>');
    }
    return new Response('const analytics="G-123";', { status: 200 });
  }) as unknown as typeof fetch;

  await assert.rejects(israelHighTechCompanies(fetchFn), /no Supabase anon key/);
});

test("stopping the run aborts a request that is still in flight", async () => {
  const controller = new AbortController();
  const fetchFn = ((_input: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
      // Never answers on its own: only the run signal can end it.
    })) as unknown as typeof fetch;

  setRunSignal(controller.signal);
  try {
    const pending = israelHighTechCompanies(fetchFn);
    controller.abort();
    await assert.rejects(pending, /abort/i);
  } finally {
    setRunSignal(null);
  }
});

test("US technology companies come from public Wikipedia categories", async () => {
  const calls: string[] = [];
  let secondPageSeen = false;
  const fetchFn = (async (input: string) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    assert.equal(url.origin + url.pathname, "https://en.wikipedia.org/w/api.php");
    assert.equal(url.searchParams.get("origin"), "*");
    assert.equal(url.searchParams.get("cmnamespace"), "0");
    const category = url.searchParams.get("cmtitle");
    if (category === US_COMPANY_CATEGORIES[0]) {
      return response(
        JSON.stringify({
          query: { categorymembers: [{ title: "Acme" }, { title: "List of Acme companies" }, { title: "Acme" }] },
        }),
      );
    }
    if (category === US_COMPANY_CATEGORIES[1]) {
      if (!url.searchParams.get("cmcontinue")) {
        return response(
          JSON.stringify({
            query: { categorymembers: [{ title: "Beta" }] },
            continue: { cmcontinue: "page-2" },
          }),
        );
      }
      secondPageSeen = url.searchParams.get("cmcontinue") === "page-2";
      return response(JSON.stringify({ query: { categorymembers: [{ title: "Gamma" }] } }));
    }
    return response(JSON.stringify({ query: { categorymembers: [] } }));
  }) as unknown as typeof fetch;

  const list = await usTechCompanies(fetchFn, US_COMPANY_CATEGORIES);
  assert.deepEqual(list, [{ name: "Acme" }, { name: "Beta" }, { name: "Gamma" }]);
  assert.equal(secondPageSeen, true, "category continuations are followed");
  assert.equal(calls.length, US_COMPANY_CATEGORIES.length + 1);
});

test("a refused US category list fails clearly instead of looking empty", async () => {
  const fetchFn = (async () => response("{}", 429)) as unknown as typeof fetch;
  await assert.rejects(usTechCompanies(fetchFn, US_COMPANY_CATEGORIES), /429/);
});

test("the Israeli registry adapter pages active companies with English names", async () => {
  const calls: URL[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    assert.match(String(new Headers(init?.headers).get("user-agent")), /JobJade/);
    return response(
      JSON.stringify({
        success: true,
        result: {
          total: 400026,
          records: [
            { "מספר חברה": 510000011, "שם חברה": "אולימפיה", "שם באנגלית": "", "סטטוס חברה": "פעילה" },
            { "מספר חברה": 510000029, "שם חברה": "אקמה", "שם באנגלית": "Acme ~Labs~ Ltd", "סטטוס חברה": "פעילה" },
            { "מספר חברה": 510000037, "שם חברה": "אקמה", "שם באנגלית": "ACME LABS LTD", "סטטוס חברה": "פעילה" },
            { "מספר חברה": 510000045, "שם חברה": "בדיקה", "שם באנגלית": "AB", "סטטוס חברה": "פעילה" },
          ],
        },
      }),
    );
  }) as unknown as typeof fetch;

  const result = await israelRegistryCompanies(fetchFn, { offset: 32000, limit: 6000 });
  assert.deepEqual(result.companies, [{ name: 'Acme "Labs" Ltd' }]);
  assert.equal(result.total, 400026);
  assert.equal(result.offset, 32000);
  assert.equal(result.nextOffset, 32004);
  const url = calls[0];
  assert.equal(url.origin + url.pathname, "https://data.gov.il/api/3/action/datastore_search");
  assert.equal(url.searchParams.get("resource_id"), ISRAEL_REGISTRY.resourceId);
  assert.equal(url.searchParams.get("limit"), "6000");
  assert.equal(url.searchParams.get("offset"), "32000");
  assert.equal(url.searchParams.get("sort"), "מספר חברה asc");
  assert.deepEqual(JSON.parse(url.searchParams.get("filters") ?? "{}"), { "סטטוס חברה": "פעילה" });
});

test("a changed registry contract fails instead of looking empty", async () => {
  const missingFields = (async () =>
    response(JSON.stringify({ success: true, result: { total: 2, records: [{ "שם חברה": "x" }] } }))) as unknown as typeof fetch;
  await assert.rejects(israelRegistryCompanies(missingFields), /format|field/i);

  const refused = (async () => response(JSON.stringify({ success: false }))) as unknown as typeof fetch;
  await assert.rejects(israelRegistryCompanies(refused), /success|failed/i);

  const html = (async () => new Response("<html>maintenance</html>", { status: 503 })) as unknown as typeof fetch;
  await assert.rejects(israelRegistryCompanies(html), /503/);
});

test("the registry metadata carries the daily update date and licence", async () => {
  const fetchFn = (async (input: string) => {
    assert.match(String(input), /package_show\?id=ica_companies/);
    return response(
      JSON.stringify({
        success: true,
        result: {
          title: "מאגר חברות",
          license_title: "Other (Open)",
          resources: [
            { id: "other", last_modified: "2026-12-20T02:00:00" },
            { id: ISRAEL_REGISTRY.resourceId, last_modified: "2026-12-21T02:12:51.692229" },
          ],
        },
      }),
    );
  }) as unknown as typeof fetch;
  const meta = await israelRegistryMeta(fetchFn);
  assert.equal(meta.lastModified, "2026-12-21T02:12:51.692229");
  assert.equal(meta.license, "Other (Open)");
  assert.equal(meta.title, "מאגר חברות");
});
