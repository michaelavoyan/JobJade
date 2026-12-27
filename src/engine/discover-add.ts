import type { Db } from "../storage/db.ts";
import { listBoards, upsertBoards } from "../storage/db.ts";
import type { DiscoverResponse } from "../shared/api.ts";
import { detect } from "./discover.ts";

/**
 * Validates a detected provider board, preserves an existing display name,
 * stores the board and returns the canonical response shared by CLI and API.
 */
export async function addCompanyFromUrl(
  db: Db,
  url: string,
  name?: string,
): Promise<DiscoverResponse> {
  const found = await detect(url, name);
  const { company, note } = found;
  const ident = (company.slug ?? company.uid ?? "").trim();
  if (!ident) throw new Error("could not determine a board identity from that URL");
  if (!company.name?.trim()) throw new Error("could not determine a company name from that URL");
  const existing = listBoards(db, false).find(
    (board) => board.ats === company.source && board.ident === ident,
  );
  const boardName = existing?.name ?? company.name.trim();
  upsertBoards(db, [
    {
      ats: company.source,
      ident,
      token: company.token,
      name: boardName,
      openRoles: existing?.openRoles,
    },
  ]);
  return {
    company: { name: boardName, source: company.source },
    boards: listBoards(db).length,
    note: note ?? null,
  };
}
