import { test } from "node:test";
import assert from "node:assert/strict";
import { SEGMENT_IDS } from "../src/shared/segments.ts";
import {
  USASPENDING_SEGMENT_NAICS,
  sweepUsaSpending,
  usaspendingRecipients,
} from "../src/engine/aggregation/usaspending.ts";
import {
  catalogBoards,
  getSweepState,
  getDiscoverySource,
  openCatalog,
  unclassifiedCatalogBoards,
} from "../src/engine/aggregation/catalog.ts";

const response = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

test("every segment has a valid USAspending NAICS query mapping", () => {
  assert.deepEqual(Object.keys(USASPENDING_SEGMENT_NAICS).sort(), [...SEGMENT_IDS].sort());
  for (const [segment, codes] of Object.entries(USASPENDING_SEGMENT_NAICS)) {
    assert.ok(codes.length > 0, `${segment} has no NAICS codes`);
    for (const code of codes) {
      assert.match(code, /^(\d{2}|\d{4}|\d{6})$/, `${segment}: ${code}`);
    }
  }
});

test("the USAspending adapter requests recipients by NAICS and cleans the page", async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return response({
      results: [
        { name: "Sodexo Management Inc.", recipient_id: "r1", uei: "UEI1", amount: 10 },
        { name: "SODEXO MANAGEMENT INC.", recipient_id: "r2", uei: "UEI2", amount: 5 },
        { name: "Miscellaneous Foreign Awardees", recipient_id: null, uei: "X" },
        { name: "", recipient_id: "r3" },
        { name: "AB", recipient_id: "r4" },
        { name: "Compass Group USA", recipient_id: "r5", uei: "UEI5", amount: 2 },
      ],
      page_metadata: { page: 2, hasNext: true },
    });
  }) as unknown as typeof fetch;

  const page = await usaspendingRecipients("food", { page: 2, limit: 50, fetchFn });
  assert.deepEqual(page, {
    recipients: [
      { name: "Sodexo Management Inc.", uei: "UEI1", recipientId: "r1", amount: 10 },
      { name: "Compass Group USA", uei: "UEI5", recipientId: "r5", amount: 2 },
    ],
    page: 2,
    hasNext: true,
  });
  const request = requests[0];
  assert.equal(
    request.url,
    "https://api.usaspending.gov/api/v2/search/spending_by_category/recipient/",
  );
  assert.equal(request.init?.method, "POST");
  assert.match(String(new Headers(request.init?.headers).get("user-agent")), /JobJade/);
  assert.deepEqual(JSON.parse(String(request.init?.body)), {
    category: "recipient",
    filters: { award_type_codes: ["A", "B", "C", "D"], naics_codes: USASPENDING_SEGMENT_NAICS.food },
    page: 2,
    limit: 50,
    subawards: false,
  });
});

test("the USAspending adapter fails closed on contract changes and errors", async () => {
  await assert.rejects(
    usaspendingRecipients("unknown", { fetchFn: (async () => response({})) as unknown as typeof fetch }),
    /unknown segment|segment/i,
  );
  const http = (async () => response({ detail: "down" }, 503)) as unknown as typeof fetch;
  await assert.rejects(usaspendingRecipients("food", { fetchFn: http }), /503/);
  const malformed = (async () => response({ results: "nope" })) as unknown as typeof fetch;
  await assert.rejects(usaspendingRecipients("food", { fetchFn: malformed }), /results|format/i);
});

test("the US sweep pages each segment, labels hits and advances cursors", async () => {
  const db = openCatalog(":memory:");
  const pagesRequested: { segment: string; page: number }[] = [];
  const probedBySegment: Record<string, string[]> = {};
  let currentSegment = "";

  const result = await sweepUsaSpending({
    db,
    segments: ["food", "healthcare"],
    skip: new Set(["knownco"]),
    discover: async ({ names }) => {
      probedBySegment[currentSegment] = names;
      return {
        names: names.length,
        probed: names.length,
        hits: names.map((name) => ({
          name,
          source: "greenhouse" as const,
          ident: name.toLowerCase().replace(/[^a-z0-9]/g, ""),
          openRoles: 2,
        })),
        checked: names,
        errors: [],
      };
    },
    fetchRecipients: async (segment, { page }) => {
      currentSegment = segment;
      pagesRequested.push({ segment, page });
      if (segment === "food") {
        return {
          recipients: [
            { name: "Sodexo Management", recipientId: "1" },
            { name: "Known Co", recipientId: "2" },
          ],
          page,
          hasNext: true,
        };
      }
      return {
        recipients: [{ name: "TriWest Healthcare", recipientId: "3" }],
        page,
        hasNext: false,
      };
    },
    now: () => "2026-12-22T03:00:00.000Z",
  });

  assert.deepEqual(pagesRequested, [
    { segment: "food", page: 1 },
    { segment: "healthcare", page: 1 },
  ]);
  assert.deepEqual(probedBySegment, {
    food: ["Sodexo Management"],
    healthcare: ["TriWest Healthcare"],
  });
  assert.equal(result.segments, 2);
  assert.equal(result.fetched, 3);
  assert.equal(result.names, 2);
  assert.equal(result.hits, 2);
  assert.equal(getSweepState(db, "US", "usaspending:food")?.cursor, 2);
  assert.equal(getSweepState(db, "US", "usaspending:healthcare")?.cursor, 1);
  const boards = catalogBoards(db, "US");
  assert.deepEqual(
    boards.map((board) => [board.name, board.segments]),
    [
      ["Sodexo Management", ["food"]],
      ["TriWest Healthcare", ["healthcare"]],
    ],
  );
  assert.deepEqual(unclassifiedCatalogBoards(db, "US"), []);
  assert.equal(getDiscoverySource(db, "US:usaspending")?.license, USASPENDING_LICENSE);
  assert.equal(
    getDiscoverySource(db, "US:usaspending")?.attribution.includes("USAspending.gov"),
    true,
  );

  // The next run starts food at page 2; healthcare wrapped to page 1.
  pagesRequested.length = 0;
  await sweepUsaSpending({
    db,
    segments: ["food", "healthcare"],
    discover: async () => ({ names: 0, probed: 0, hits: [], checked: [], errors: [] }),
    fetchRecipients: async (segment, { page }) => {
      pagesRequested.push({ segment, page });
      return { recipients: [], page, hasNext: false };
    },
    now: () => "2026-12-29T03:00:00.000Z",
  });
  assert.deepEqual(pagesRequested, [
    { segment: "food", page: 2 },
    { segment: "healthcare", page: 1 },
  ]);
});

test("a failed discovery does not advance the segment cursor", async () => {
  const db = openCatalog(":memory:");
  await sweepUsaSpending({
    db,
    segments: ["retail"],
    discover: async () => {
      throw new Error("probe down");
    },
    fetchRecipients: async (_segment, { page }) => ({
      recipients: [{ name: "Acme Retail", recipientId: "1" }],
      page,
      hasNext: true,
    }),
    now: () => "2026-12-22T03:00:00.000Z",
  });
  assert.equal(getSweepState(db, "US", "usaspending:retail"), null);
});

const USASPENDING_LICENSE = "U.S. federal government public data (public domain)";
