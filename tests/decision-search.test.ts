import { test } from "node:test";
import assert from "node:assert/strict";
import { searchDecisions, type DecisionSearchSource } from "../src/engine/decision-search.ts";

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
    description: "Services in Node.js and TypeScript.",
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
