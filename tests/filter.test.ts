import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldsTitleMatcher, trackAcceptsTitle } from "../src/engine/filter/title.ts";
import type { Track } from "../src/engine/config.ts";

const emTrack: Track = {
  key: "b_senior_em",
  label: "Senior EM",
  enabled: true,
  weight: 1,
  order: 1,
  brief: "",
  title_include: ["engineering manager", "team lead", "head of engineering"],
  title_exclude: ["vp ", "chief"],
};

test("a track accepts level and domain tokens, not only exact phrases", () => {
  const track = {
    ...emTrack,
    title_include: ["engineering manager"],
    level_tokens: ["manager", "lead", "head", "director"],
    domain_tokens: ["mobile", "client-side", "frontend"],
  };
  assert.equal(trackAcceptsTitle("Mobile Engineering Team Leader", track), true);
  assert.equal(trackAcceptsTitle("Head of Client-Side Engineering", track), true);
  assert.equal(trackAcceptsTitle("Mobile Group Manager", track), true);
  assert.equal(trackAcceptsTitle("Software Engineering Team Leader", track), false, "no domain token");
  assert.equal(trackAcceptsTitle("Sales Manager", track), false, "no domain token");
  assert.equal(trackAcceptsTitle("Mobile Engineer", track), false, "no level token");

  const generic = { ...track, domain_tokens: [], function_tokens: ["engineering"] };
  assert.equal(trackAcceptsTitle("Software Engineering Team Leader", generic), true);
  assert.equal(trackAcceptsTitle("VP HR", generic), false, "a level word alone is not a function");
  assert.equal(trackAcceptsTitle("Director of Marketing", generic), false);
  assert.equal(trackAcceptsTitle("Head of Engineering", generic), true);
});

test("the title matcher supports custom plan fields without a catalog entry", () => {
  const track: Track = {
    key: "nurse_manager",
    label: "Nurse Manager",
    enabled: true,
    weight: 1,
    order: 1,
    brief: "",
    title_include: ["nurse manager", "nursing team lead"],
    title_exclude: [],
    field: "nursing_leadership",
  };
  const matcher = fieldsTitleMatcher(["nursing_leadership"], [track]);
  assert.equal(matcher("Nurse Manager, ICU"), true);
  assert.equal(matcher("Nursing Team Lead"), true);
  assert.equal(matcher("Staff Nurse"), false);
});
