import { afterEach, expect, test } from "vitest";
import { readLocal, readSession } from "../../src/ui/storage.ts";

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

test("readLocal returns the stored value", () => {
  localStorage.setItem("jobjade.theme.v1", "dark");
  expect(readLocal("jobjade.theme.v1")).toBe("dark");
  expect(readLocal("jobjade.missing")).toBeNull();
});

test("readSession returns the stored value", () => {
  sessionStorage.setItem("jobjade.scroll.v1:/", "1200");
  expect(readSession("jobjade.scroll.v1:/")).toBe("1200");
  expect(readSession("jobjade.missing")).toBeNull();
});
