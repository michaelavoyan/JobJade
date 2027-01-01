import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MIN_DISPLAY_SCORE,
  applyDisplayScoreFloor,
  normalizeMinDisplayScore,
} from "../src/shared/score.ts";

test("the display minimum normalizes to a rounded score in [20, 100]", () => {
  assert.equal(MIN_DISPLAY_SCORE, 20);
  assert.equal(normalizeMinDisplayScore("19"), 20);
  assert.equal(normalizeMinDisplayScore("0"), 20);
  assert.equal(normalizeMinDisplayScore("-5"), 20);
  assert.equal(normalizeMinDisplayScore("20.4"), 20);
  assert.equal(normalizeMinDisplayScore("20.5"), 21);
  assert.equal(normalizeMinDisplayScore("70"), 70);
  assert.equal(normalizeMinDisplayScore("150"), 100);
  assert.equal(normalizeMinDisplayScore("abc"), 20);
  assert.equal(normalizeMinDisplayScore(""), 20);
  assert.equal(normalizeMinDisplayScore("Infinity"), 20);
  assert.equal(normalizeMinDisplayScore(null), 20);
  assert.equal(normalizeMinDisplayScore(undefined), 20);
});

test("the configured threshold floor keeps values above 20 and falls back on invalid input", () => {
  assert.equal(applyDisplayScoreFloor(5), 20);
  assert.equal(applyDisplayScoreFloor(65), 65);
  assert.equal(applyDisplayScoreFloor(150), 150);
  assert.equal(applyDisplayScoreFloor(Number.NaN), 20);
});
