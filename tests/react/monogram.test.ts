import { expect, test } from "vitest";
import { monogramFor } from "../../src/ui/components/matches/companyMonogram.ts";

test("company monograms derive up to two initials without external assets", () => {
  expect(monogramFor("SentinelOne")).toEqual({ initials: "SE", tone: expect.any(Number) });
  expect(monogramFor("Example Corp").initials).toBe("EX");
  expect(monogramFor("Acme Robotics").initials).toBe("AR");
  expect(monogramFor("Via").initials).toBe("VI");
  expect(monogramFor("ויה").initials).toBe("וי");
  expect(monogramFor("!!!").initials).toBe("?");
});

test("company monogram tones are deterministic and bounded", () => {
  const first = monogramFor("Example Name");
  expect(monogramFor("Example Name")).toEqual(first);
  expect(first.tone).toBeGreaterThanOrEqual(0);
  expect(first.tone).toBeLessThan(6);
  const tones = new Set(
    ["Acme", "Globex", "Initech", "Umbrella", "Hooli", "Soylent"].map((name) => monogramFor(name).tone),
  );
  expect(tones.size).toBeGreaterThan(1);
});
