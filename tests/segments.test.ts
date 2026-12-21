import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SEGMENTS,
  SEGMENT_IDS,
  boardsForSegments,
  normalizeSegmentIds,
} from "../src/shared/segments.ts";

test("the segment taxonomy has unique ids, labels and context", () => {
  assert.ok(SEGMENTS.length >= 10);
  assert.equal(new Set(SEGMENT_IDS).size, SEGMENTS.length);
  for (const segment of SEGMENTS) {
    assert.match(segment.id, /^[a-z][a-z0-9_]*$/);
    assert.ok(segment.label.trim());
    assert.ok(segment.context.trim());
    assert.equal(SEGMENT_IDS.includes(segment.id), true);
  }
});

test("segment ids are normalized, filtered to the taxonomy and capped", () => {
  assert.deepEqual(normalizeSegmentIds(["Tech", " food ", "tech", "unknown"]), ["tech", "food"]);
  assert.deepEqual(normalizeSegmentIds(["tech", "food", "finance", "retail", "healthcare"], 3), [
    "tech",
    "food",
    "finance",
  ]);
  assert.deepEqual(normalizeSegmentIds(null), []);
  assert.deepEqual(normalizeSegmentIds("tech"), []);
  assert.deepEqual(normalizeSegmentIds(["tech"], 3, ["food"]), []);
});

test("boards are selected by segment while unclassified boards stay eligible", () => {
  const boards = [
    { ident: "tech", segments: ["tech"] },
    { ident: "food", segments: ["food"] },
    { ident: "unknown" },
  ];

  assert.deepEqual(boardsForSegments(boards, []).map((b) => b.ident), [
    "tech",
    "food",
    "unknown",
  ]);
  assert.deepEqual(boardsForSegments(boards, ["food"]).map((b) => b.ident), [
    "food",
    "unknown",
  ]);
});

test("a segment with no matching boards falls back to the whole directory", () => {
  const boards = [
    { ident: "tech", segments: ["tech"] },
    { ident: "food", segments: ["food"] },
  ];
  assert.deepEqual(boardsForSegments(boards, ["healthcare"]).map((b) => b.ident), [
    "tech",
    "food",
  ]);
});
