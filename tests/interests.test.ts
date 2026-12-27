import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_INTEREST_LENGTH,
  MAX_INTERESTS,
  mergeInterests,
  normalizeInterests,
} from "../src/shared/profile.ts";

test("interests trim, dedupe case-insensitively and cap length and count", () => {
  const long = "x".repeat(MAX_INTEREST_LENGTH + 10);
  const exactLong = "y".repeat(MAX_INTEREST_LENGTH);
  const values = [
    "  Platform  ",
    "platform",
    "",
    long,
    exactLong,
    ...Array.from({ length: MAX_INTERESTS + 3 }, (_, i) => `Topic ${i}`),
  ];
  const result = normalizeInterests(values);
  assert.equal(result.length, MAX_INTERESTS);
  assert.equal(result[0], "Platform");
  assert.equal(result[1], long.slice(0, MAX_INTEREST_LENGTH));
  assert.equal(result[2], exactLong);
  assert.equal(result[3], "Topic 0");
  assert.ok(!result.includes("platform"));
  assert.deepEqual(
    normalizeInterests(Array.from({ length: MAX_INTERESTS }, (_, i) => `One ${i}`)).length,
    MAX_INTERESTS,
  );
});

test("non-array and non-string interest values are ignored", () => {
  assert.deepEqual(normalizeInterests(undefined), []);
  assert.deepEqual(normalizeInterests("platform, node"), []);
  assert.deepEqual(normalizeInterests({}), []);
  assert.deepEqual(
    normalizeInterests(["platform", null, 42, true, {}, ["nested"], "node"]),
    ["platform", "node"],
  );
});

test("merging chips preserves order and applies the shared cap", () => {
  const current = ["Platform"];
  const next = mergeInterests(current, ["platform", "  Node  ", "Devrel"]);
  assert.deepEqual(next, ["Platform", "Node", "Devrel"]);
  const full = Array.from({ length: MAX_INTERESTS }, (_, i) => `One ${i}`);
  assert.deepEqual(mergeInterests(full, ["Overflow"]), full);
});
