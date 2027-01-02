import { test } from "node:test";
import assert from "node:assert/strict";
import { searchDecisions, type DecisionSearchSource } from "../src/engine/decision-search.ts";
import {
  DECISION_QUERY_MAX_LENGTH,
  JOB_QUERY_MAX_LENGTH,
  normalizeDecisionQuery,
  normalizeJobQuery,
} from "../src/shared/search.ts";

function row(over: Partial<DecisionSearchSource> = {}): DecisionSearchSource {
  return {
    jobId: "a",
    label: "skipped",
    company: "Example Corp",
    title: "JavaScript Developer",
    at: "2026-01-01T00:00:00.000Z",
    locations: ["Tel Aviv"],
    description: "Build web applications.",
    ...over,
  };
}

const rows: DecisionSearchSource[] = [
  row({ jobId: "js-dev", title: "JavaScript Developer" }),
  row({
    jobId: "frontend",
    title: "Frontend Engineer",
    description: "Build interfaces with JavaScript and React.",
    at: "2026-01-03T00:00:00.000Z",
  }),
  row({
    jobId: "fullstack",
    title: "Full-Stack Developer",
    description: "Services in TypeScript and React.", // no JavaScript/JS token
  }),
  row({
    jobId: "python",
    title: "Python Developer",
    description: "Django APIs and pandas.",
  }),
  row({
    jobId: "designer",
    title: "Product Designer",
    description: "Prototype flows in JavaScript.",
  }),
  row({
    jobId: "noted",
    title: "Data Engineer",
    note: "prefer javascript-focused backend work",
    description: "Warehouse pipelines.",
  }),
  row({
    jobId: "sales",
    label: "applied",
    title: "Sales Manager",
    description: "Account planning.",
  }),
];

test("free-text search finds related hidden jobs across title, description, note and stemmed roles", () => {
  const ids = searchDecisions(rows, "javascript developer").map((entry) => entry.jobId);
  assert.deepEqual(new Set(ids), new Set(["js-dev", "frontend", "fullstack", "noted"]));
  assert.ok(!ids.includes("python"), "developer alone does not match without JavaScript evidence");
  assert.ok(!ids.includes("designer"), "JavaScript alone does not match without a developer role");
  assert.ok(!ids.includes("sales"));
});

test("search handles abbreviations, frameworks, hyphenated compounds and duplicates", () => {
  assert.deepEqual(
    searchDecisions(rows, "JS engineer").map((entry) => entry.jobId).sort(),
    ["frontend", "fullstack", "js-dev", "noted"],
  );
  assert.ok(searchDecisions(rows, "full-stack").some((entry) => entry.jobId === "fullstack"));
  assert.ok(searchDecisions(rows, "react").some((entry) => entry.jobId === "frontend"));
  assert.ok(searchDecisions(rows, "typescript").some((entry) => entry.jobId === "fullstack"));
  assert.deepEqual(
    searchDecisions(rows, "developer developer").map((entry) => entry.jobId),
    searchDecisions(rows, "developer").map((entry) => entry.jobId),
  );
});

test("search ignores stop words and returns nothing when no meaningful terms remain", () => {
  assert.deepEqual(
    searchDecisions(rows, "the javascript developer").map((entry) => entry.jobId),
    searchDecisions(rows, "javascript developer").map((entry) => entry.jobId),
  );
  assert.deepEqual(searchDecisions(rows, "the and or"), []);
  assert.deepEqual(searchDecisions(rows, "a"), []);
});

test("an empty query returns every decision and invalid labels are skipped", () => {
  const all = searchDecisions([...rows, row({ jobId: "bad", label: "unknown" })], "  ");
  assert.equal(all.length, rows.length);
  assert.ok(!all.some((entry) => entry.jobId === "bad"));
});

test("very long posting text stays linear and bounded", () => {
  const result = searchDecisions(
    [row({ description: `javascript developer ${"a".repeat(200_000)}` })],
    "javascript developer",
  );
  assert.equal(result.length, 1);
});

test("queries are capped to 120 characters and shared query helpers agree", () => {
  assert.equal(DECISION_QUERY_MAX_LENGTH, 120);
  assert.equal(JOB_QUERY_MAX_LENGTH, 80);
  assert.equal(normalizeDecisionQuery(`  ${"a".repeat(130)}  `).length, 120);
  assert.equal(normalizeJobQuery(`  ${"b".repeat(100)}  `).length, 80);
  const token = "x".repeat(100);
  const description = `javascript developer ${token} zzz`;
  assert.ok(description.length > DECISION_QUERY_MAX_LENGTH);
  assert.deepEqual(searchDecisions([row({ description })], description), []);
});

test("company, locations and stage are searchable fields", () => {
  const company = row({ jobId: "co", company: "Acme Labs" });
  assert.equal(searchDecisions([company], "acme").length, 1);
  const located = row({ jobId: "loc", locations: ["Herzliya"] });
  assert.equal(searchDecisions([located], "herzliya").length, 1);
  assert.equal(searchDecisions([located], "tel aviv").length, 0);
  const applied = row({ jobId: "applied", label: "applied", title: "Manager" });
  assert.equal(searchDecisions([applied], "applied").length, 1);
});

test("the JavaScript query expands to related technologies one way", () => {
  const reactOnly = row({ jobId: "react", title: "Frontend Developer", description: "React apps." });
  assert.equal(searchDecisions([reactOnly], "javascript developer").length, 1);
  const jsOnly = row({ jobId: "js", title: "JavaScript Developer", description: "Browser apps." });
  assert.equal(searchDecisions([jsOnly], "react").length, 0);
});

test("title matches rank above description-only matches, then newest first", () => {
  const ranked = searchDecisions(
    [
      row({ jobId: "desc", title: "Support Engineer", description: "JavaScript developer tools", at: "2026-01-04T00:00:00.000Z" }),
      row({ jobId: "title", title: "JavaScript Developer", description: "General role.", at: "2026-01-01T00:00:00.000Z" }),
      row({ jobId: "title-newer", title: "JavaScript Developer", description: "General role.", at: "2026-01-02T00:00:00.000Z" }),
    ],
    "javascript developer",
  ).map((entry) => entry.jobId);
  assert.deepEqual(ranked, ["title-newer", "title", "desc"]);
});
