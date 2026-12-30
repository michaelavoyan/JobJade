import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { monogramFor } from "../src/ui/components/matches/companyMonogram.ts";

test("company monograms derive up to two initials without external assets", () => {
  assert.equal(monogramFor("ExampleOne").initials, "EX");
  assert.equal(monogramFor("Example Corp").initials, "EX");
  assert.equal(monogramFor("Example Robotics").initials, "ER");
  assert.equal(monogramFor("Example").initials, "EX");
  assert.equal(monogramFor("דוגמה").initials, "דו");
  assert.equal(monogramFor("!!!").initials, "?");
});

test("legal suffixes with dots, quotes and Hebrew forms are ignored", () => {
  assert.equal(monogramFor("Example S.A.").initials, "EX");
  assert.equal(monogramFor("Example B.V.").initials, "EX");
  assert.equal(monogramFor("Example L.L.C.").initials, "EX");
  assert.equal(monogramFor("Example P.L.C.").initials, "EX");
  assert.equal(monogramFor('אקמה בע"מ').initials, "אק");
  assert.equal(monogramFor("אקמה בע״מ").initials, "אק");
  assert.equal(monogramFor('Example בע"מ').initials, "EX");
  assert.equal(monogramFor("S.A. Systems").initials, "SS");
});

test("company monogram tones are deterministic and bounded", () => {
  const first = monogramFor("Example Name");
  assert.deepEqual(monogramFor("Example Name"), first);
  assert.ok(first.tone >= 0 && first.tone < 6);
  const tones = new Set(
    ["Example One", "Example Two", "Example Three", "Example Four", "Example Five", "Example Six"].map(
      (name) => monogramFor(name).tone,
    ),
  );
  assert.ok(tones.size > 1);
});

test("company monogram tone tokens exist in both theme palettes without duplicated rules", () => {
  const css = readFileSync(resolve(import.meta.dirname, "../src/ui/styles.css"), "utf8");
  for (let tone = 0; tone < 6; tone++) {
    for (const part of ["bg", "fg"]) {
      const matches = css.match(new RegExp(`--company-tone-${tone}-${part}:`, "g")) ?? [];
      assert.equal(matches.length, 2, `--company-tone-${tone}-${part}`);
    }
  }
  assert.doesNotMatch(css, /\[data-theme="light"\]\s+\.company-mark/);
  assert.doesNotMatch(css, /\.company-mark[^}]*--mark-bg/);
});
