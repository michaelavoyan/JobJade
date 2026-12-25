/**
 * Synthetic production health check for JobJade.
 *
 * Used by the scheduled monitor workflow and by the deploy canary. Checks only
 * public, aggregate-safe endpoints and headers; prints no response bodies,
 * keys or CV/job content.
 */
const base = (process.env.HEALTH_URL ?? "https://jobjade.com").replace(/\/+$/, "");
const expectedRelease = (process.env.EXPECTED_RELEASE ?? "").trim();
// The index builds weekly. Eight days allows one missed weekly build while
// still catching a stalled or broken index; alert thresholds match.
const maxIndexAgeHours = Number(process.env.MAX_INDEX_AGE_HOURS ?? "192");

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

const results: CheckResult[] = [];

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${detail}`);
}

async function get(path: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: "GET",
    redirect: "follow",
    headers: { "user-agent": "jobjade-observability/1.0" },
    signal: AbortSignal.timeout(15_000),
  });
}

async function checkRoot(): Promise<void> {
  try {
    const res = await get("/");
    const body = await res.text();
    const headersOk =
      (res.headers.get("x-robots-tag") ?? "").includes("noindex") &&
      res.headers.get("cross-origin-opener-policy") === "same-origin" &&
      res.headers.get("cross-origin-embedder-policy") === "require-corp";
    const bodyOk = body.includes('<div id="root">');
    record("root", res.status === 200 && headersOk && bodyOk, `status=${res.status} headers=${headersOk} body=${bodyOk}`);
  } catch (error) {
    record("root", false, (error as Error).message);
  }
}

async function checkHealth(): Promise<void> {
  // A Worker secret update can take a few seconds to reach every edge. When
  // deploy expects a specific release, retry within a bounded budget instead
  // of failing on a stale edge that is about to settle.
  const attempts = expectedRelease
    ? Math.max(1, Math.floor(Number(process.env.HEALTH_RELEASE_ATTEMPTS ?? "15")))
    : 1;
  const retryMs = Math.max(0, Number(process.env.HEALTH_RELEASE_RETRY_MS ?? "2000"));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await get("/api/health");
      const body = (await res.json().catch(() => null)) as { ok?: unknown; release?: unknown } | null;
      const releaseOk = !expectedRelease || body?.release === expectedRelease;
      const ok =
        res.status === 200 &&
        body?.ok === true &&
        res.headers.get("cache-control") === "no-store" &&
        releaseOk;
      const detail = `status=${res.status} release=${String(body?.release ?? "none")}${expectedRelease ? ` expected=${expectedRelease}` : ""}`;
      if (ok || attempt === attempts) {
        record("health", ok, detail);
        return;
      }
    } catch (error) {
      if (attempt === attempts) {
        record("health", false, (error as Error).message);
        return;
      }
    }
    if (retryMs > 0) await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
}

async function checkIndex(): Promise<void> {
  try {
    const res = await get("/api/companies?market=IL");
    const body = (await res.json().catch(() => null)) as { payload?: unknown; signature?: unknown } | null;
    const payload = typeof body?.payload === "string" ? body.payload : "";
    const signature = typeof body?.signature === "string" ? body.signature : "";
    let detail = `status=${res.status}`;
    let ok = res.status === 200 && Boolean(payload && signature);
    if (ok) {
      const index = JSON.parse(payload) as { market?: unknown; builtAt?: unknown; boards?: unknown };
      const builtAt = typeof index.builtAt === "string" ? Date.parse(index.builtAt) : NaN;
      const ageHours = Number.isFinite(builtAt) ? (Date.now() - builtAt) / 3_600_000 : Infinity;
      const boards = Array.isArray(index.boards) ? index.boards.length : 0;
      ok = index.market === "IL" && boards > 0 && ageHours <= maxIndexAgeHours;
      detail += ` market=${String(index.market ?? "none")} boards=${boards} ageHours=${Number.isFinite(ageHours) ? ageHours.toFixed(1) : "invalid"}`;
    }
    record("company-index-IL", ok, detail);
  } catch (error) {
    record("company-index-IL", false, (error as Error).message);
  }
}

async function checkAnalyticsContract(): Promise<void> {
  try {
    const res = await get("/api/analytics");
    const contentType = res.headers.get("content-type") ?? "";
    const ok = res.status === 405 && contentType.includes("application/json");
    record("analytics-contract", ok, `status=${res.status}`);
  } catch (error) {
    record("analytics-contract", false, (error as Error).message);
  }
}

await checkRoot();
await checkHealth();
await checkIndex();
await checkAnalyticsContract();

const failed = results.filter((result) => !result.ok);
if (failed.length) {
  console.error(`health check failed (${failed.length}/${results.length}): ${failed.map((f) => f.name).join(", ")}`);
  process.exit(1);
}
console.log(`health check green (${results.length}/${results.length})`);
