import { test } from "node:test";
import assert from "node:assert/strict";
import { addCompanyFromUrl } from "../src/engine/discover-add.ts";
import { listBoards, open, upsertBoards } from "../src/storage/db.ts";

test("addCompanyFromUrl persists a board and preserves an existing display name", async () => {
  const db = open(":memory:");
  const first = await addCompanyFromUrl(db, "https://apply.workable.com/example-co/");
  assert.deepEqual(first.company, { name: "example-co", source: "workable" });
  assert.equal(first.note, null);
  assert.equal(first.boards, 1);
  assert.deepEqual(listBoards(db).map((board) => [board.ats, board.ident, board.name]), [
    ["workable", "example-co", "example-co"],
  ]);

  upsertBoards(db, [{ ats: "workable", ident: "example-co", name: "example-co", openRoles: 7 }]);
  const renamed = await addCompanyFromUrl(db, "https://apply.workable.com/example-co/", "Renamed");
  assert.equal(renamed.company.name, "example-co", "an existing board keeps its stored name");
  assert.equal(renamed.boards, 1);
  assert.equal(listBoards(db)[0]?.name, "example-co");
  assert.equal(listBoards(db)[0]?.openRoles, 7, "existing metadata is preserved");
});

test("addCompanyFromUrl rejects missing board identities and unsupported hosts", async () => {
  const db = open(":memory:");
  await assert.rejects(() => addCompanyFromUrl(db, "https://jobs.lever.co/"), /Lever board/);
  await assert.rejects(() => addCompanyFromUrl(db, "https://apply.workable.com/"), /Workable board/);
  await assert.rejects(() => addCompanyFromUrl(db, "https://example.com/careers"), /unsupported host/);
  assert.equal(listBoards(db).length, 0);
});
