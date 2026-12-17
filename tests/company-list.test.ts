import { test } from "node:test";
import assert from "node:assert/strict";
import { israelHighTechCompanies, usTechCompanies, US_COMPANY_CATEGORIES } from "../src/engine/company-list.ts";
import { setRunSignal } from "../src/engine/util.ts";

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

  const list = await usTechCompanies(fetchFn);
  assert.deepEqual(list, [{ name: "Acme" }, { name: "Beta" }, { name: "Gamma" }]);
  assert.equal(secondPageSeen, true, "category continuations are followed");
  assert.equal(calls.length, US_COMPANY_CATEGORIES.length + 1);
});

test("a refused US category list fails clearly instead of looking empty", async () => {
  const fetchFn = (async () => response("{}", 429)) as unknown as typeof fetch;
  await assert.rejects(usTechCompanies(fetchFn), /429/);
});
