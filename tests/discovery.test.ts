import { test } from "node:test";
import assert from "node:assert/strict";
import { boardToCompany } from "../src/engine/discovery.ts";

test("a remembered board becomes a collectable company", () => {
  assert.deepEqual(
    boardToCompany({ ats: "greenhouse", ident: "acme", name: "Acme" }),
    { name: "Acme", source: "greenhouse", ident: "acme", slug: "acme" },
  );
  assert.deepEqual(boardToCompany({ ats: "lever", ident: "acme", name: "Acme" }), {
    name: "Acme",
    source: "lever",
    ident: "acme",
    slug: "acme",
  });
  assert.deepEqual(boardToCompany({ ats: "ashby", ident: "acme", name: "Acme" }), {
    name: "Acme",
    source: "ashby",
    ident: "acme",
    slug: "acme",
  });
});

test("a Comeet board keeps its token, which the API requires", () => {
  assert.deepEqual(
    boardToCompany({ ats: "comeet", ident: "72.006", token: "abc123", name: "Acme" }),
    { name: "Acme", source: "comeet", ident: "72.006", uid: "72.006", token: "abc123" },
  );
});
