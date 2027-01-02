import { test } from "node:test";
import assert from "node:assert/strict";
import { searchDecisions, type DecisionSearchSource } from "../src/engine/decision-search.ts";
import { parseDecisionSearchResponse } from "../src/shared/api-validate.ts";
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
  const cappedSurrogate = normalizeDecisionQuery(`${"a".repeat(119)}😀`);
  assert.equal(cappedSurrogate.length, 119);
  assert.equal([...cappedSurrogate].pop(), "a");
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

function textOf(segments: readonly { text: string }[]): string {
  return segments.map((segment) => segment.text).join("");
}

function matchedText(segments: readonly { text: string; matched: boolean }[]): string {
  return segments
    .filter((segment) => segment.matched)
    .map((segment) => segment.text)
    .join("");
}

test("search evidence preserves original casing and hyphenated ranges", () => {
  const [hit] = searchDecisions(
    [row({ jobId: "case", company: "EXAmple Labs", title: "FULL-STACK Engineer" })],
    "full-stack",
  );
  assert.ok(hit);
  const title = hit.matches.find((match) => match.field === "title");
  assert.ok(title);
  assert.equal(textOf(title.segments), "FULL-STACK Engineer");
  assert.equal(matchedText(title.segments), "FULL-STACK");

  const [stack] = searchDecisions([row({ jobId: "stack", title: "FULL-STACK Engineer" })], "stack");
  const stackTitle = stack.matches.find((match) => match.field === "title");
  assert.ok(stackTitle);
  assert.equal(matchedText(stackTitle.segments), "STACK");

  const [company] = searchDecisions([row({ jobId: "co", company: "EXAmple Labs", title: "Role" })], "example");
  const companyMatch = company.matches.find((match) => match.field === "company");
  assert.ok(companyMatch);
  assert.equal(textOf(companyMatch.segments), "EXAmple Labs");
  assert.equal(matchedText(companyMatch.segments), "EXAmple");
});

test("title and company matches alone explain covered terms without extra context", () => {
  const [hit] = searchDecisions(
    [
      row({
        jobId: "covered",
        title: "JavaScript Developer",
        description: "JavaScript and React developer",
        note: "javascript",
      }),
    ],
    "javascript developer",
  );
  assert.deepEqual(
    hit.matches.map((match) => match.field),
    ["title"],
  );
  const title = hit.matches[0];
  assert.equal(textOf(title.segments), "JavaScript Developer");
  assert.equal(matchedText(title.segments), "JavaScriptDeveloper");
});

test("alias and related-technology matches show the actual matched evidence", () => {
  const [hit] = searchDecisions(
    [
      row({
        jobId: "alias",
        title: "Frontend Engineer",
        description: "Build applications with React.",
      }),
    ],
    "javascript developer",
  );
  assert.ok(hit);
  const title = hit.matches.find((match) => match.field === "title");
  const description = hit.matches.find((match) => match.field === "description");
  assert.ok(title);
  assert.ok(description);
  assert.equal(matchedText(title.segments), "Engineer");
  assert.equal(matchedText(description.segments), "React");
  assert.equal(textOf(description.segments), "Build applications with React.");
});

test("context picks hidden fields only when they cover unexplained query terms", () => {
  const [note] = searchDecisions(
    [
      row({
        jobId: "note",
        title: "Frontend Engineer",
        note: "prefer javascript-focused backend work",
        description: "Build interfaces with JavaScript.",
        locations: ["Herzliya"],
      }),
    ],
    "javascript developer",
  );
  assert.deepEqual(
    note.matches.map((match) => match.field),
    ["title", "note"],
  );
  const noteMatch = note.matches.find((match) => match.field === "note");
  assert.ok(noteMatch);
  assert.equal(matchedText(noteMatch.segments), "javascript");

  const [location] = searchDecisions(
    [
      row({
        jobId: "loc",
        title: "Product Designer",
        locations: ["Tel Aviv", "Herzliya"],
        description: "Design systems.",
      }),
    ],
    "herzliya",
  );
  assert.deepEqual(
    location.matches.map((match) => match.field),
    ["location"],
  );
  assert.equal(textOf(location.matches[0].segments), "Herzliya");
  assert.equal(matchedText(location.matches[0].segments), "Herzliya");

  const [stage] = searchDecisions(
    [row({ jobId: "stage", label: "applied", title: "Manager", description: "Planning." })],
    "applied",
  );
  assert.deepEqual(
    stage.matches.map((match) => match.field),
    ["stage"],
  );
  assert.equal(textOf(stage.matches[0].segments), "applied");
});

test("split terms across hidden fields include every necessary context", () => {
  const [hit] = searchDecisions(
    [
      row({
        jobId: "split",
        title: "Product Designer",
        note: "prefer javascript work",
        locations: ["Herzliya"],
        description: "Design systems.",
      }),
    ],
    "javascript herzliya",
  );
  assert.deepEqual(
    hit.matches.map((match) => match.field),
    ["note", "location"],
  );
  assert.equal(matchedText(hit.matches[0].segments), "javascript");
  assert.equal(matchedText(hit.matches[1].segments), "Herzliya");
});

test("locations in one search show only relevant locations joined within the snippet bound", () => {
  const [hit] = searchDecisions(
    [
      row({
        jobId: "multi-loc",
        title: "Product Designer",
        locations: ["Tel Aviv", "Herzliya"],
        description: "Design systems.",
      }),
    ],
    "tel herzliya",
  );
  assert.deepEqual(
    hit.matches.map((match) => match.field),
    ["location"],
  );
  assert.equal(textOf(hit.matches[0].segments), "Tel Aviv · Herzliya");
  assert.equal(matchedText(hit.matches[0].segments), "TelHerzliya");
});

test("description snippets are bounded, marked and centered with ellipses", () => {
  const prefix = "word ".repeat(80);
  const suffix = "tail ".repeat(80);
  const description = `${prefix}JavaScript developer tooling ${suffix}`;
  const [hit] = searchDecisions(
    [row({ jobId: "long", title: "Frontend Engineer", description })],
    "javascript developer",
  );
  const context = hit.matches.find((match) => match.field === "description");
  assert.ok(context);
  const text = textOf(context.segments);
  assert.ok(text.length <= 140, `snippet too long: ${text.length}`);
  assert.ok(text.startsWith("…"));
  assert.ok(text.endsWith("…"));
  assert.ok(text.includes("JavaScript"));

  const startDesc = `JavaScript ${"word ".repeat(100)}`;
  const [startHit] = searchDecisions(
    [row({ jobId: "start", title: "Role", description: startDesc })],
    "javascript",
  );
  const startText = textOf(
    startHit.matches.find((match) => match.field === "description")!.segments,
  );
  assert.ok(startText.startsWith("JavaScript"));
  assert.ok(!startText.startsWith("…"));
  assert.ok(startText.endsWith("…"));
  assert.ok(startText.length <= 140);

  const endDesc = `${"word ".repeat(100)}JavaScript`;
  const [endHit] = searchDecisions(
    [row({ jobId: "end", title: "Role", description: endDesc })],
    "javascript",
  );
  const endText = textOf(endHit.matches.find((match) => match.field === "description")!.segments);
  assert.ok(endText.endsWith("JavaScript"));
  assert.ok(!endText.endsWith("…"));
  assert.ok(endText.startsWith("…"));
  assert.ok(endText.length <= 140);
});

test("snippets preserve surrogate pairs and RTL text while highlighting", () => {
  const description = `${"😀 ".repeat(100)}JavaScript ${"😀 ".repeat(100)}`;
  const [emoji] = searchDecisions(
    [row({ jobId: "emoji", title: "Role", description })],
    "javascript",
  );
  const emojiText = textOf(emoji.matches.find((match) => match.field === "description")!.segments);
  assert.equal(emojiText.split("😀").length - 1, emojiText.match(/😀/gu)?.length ?? 0);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(emojiText));
  assert.ok(emojiText.includes("JavaScript"));

  const [rtl] = searchDecisions(
    [row({ jobId: "rtl", title: "מפתח JavaScript", company: "חברת דוגמה" })],
    "javascript",
  );
  const rtlTitle = rtl.matches.find((match) => match.field === "title");
  assert.ok(rtlTitle);
  assert.equal(matchedText(rtlTitle.segments), "JavaScript");
  assert.equal(textOf(rtlTitle.segments), "מפתח JavaScript");
});

test("engine output round-trips through the shared parser for long multi-field context and dense matches", () => {
  const longNote = `javascript ${"needle ".repeat(60)}`;
  const longLocation = `Herzliya ${"place ".repeat(60)}`;
  const longDescription = `Kubernetes ${"cluster ".repeat(60)}`;
  const hits = searchDecisions(
    [
      row({
        jobId: "split-long",
        title: "Platform Role",
        company: "Example Corp",
        note: longNote,
        locations: [longLocation],
        description: longDescription,
      }),
    ],
    "javascript herzliya kubernetes",
  );
  const parsed = parseDecisionSearchResponse({ decisions: hits });
  assert.equal(parsed.decisions.length, 1);
  const contexts = parsed.decisions[0].matches.filter((match) =>
    ["note", "location", "description"].includes(match.field),
  );
  assert.equal(contexts.length, 3);
  const lengths = contexts.map((match) =>
    match.segments.map((segment) => segment.text).join("").length,
  );
  assert.ok(lengths.every((length) => length <= 140));
  assert.ok(lengths.reduce((total, length) => total + length, 0) > 200);
  assert.notEqual(
    contexts.find((match) => match.field === "note")!.segments.map((s) => s.text).join(""),
    longNote,
  );

  const dense = searchDecisions(
    [row({ jobId: "dense", title: "Role", company: "Example", description: "js ".repeat(100) })],
    "javascript",
  );
  const denseMatch = dense[0].matches.find((match) => match.field === "description");
  assert.ok(denseMatch);
  assert.ok(denseMatch.segments.length > 64);
  assert.doesNotThrow(() => parseDecisionSearchResponse({ decisions: dense }));
});

test("snippets do not leave trailing whitespace before the closing ellipsis", () => {
  const description = `${"word ".repeat(60)}JavaScript ${"word ".repeat(60)}`;
  const [hit] = searchDecisions(
    [row({ jobId: "space", title: "Role", description })],
    "javascript",
  );
  const text = textOf(hit.matches.find((match) => match.field === "description")!.segments);
  assert.ok(!/\s…$/.test(text), JSON.stringify(text));
  assert.ok(text.length <= 140);
});
