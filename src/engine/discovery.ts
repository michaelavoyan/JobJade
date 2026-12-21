import type { Company } from "./config.ts";

/**
 * A stored board in the shape the collection adapters consume. Search-based
 * company discovery was removed; boards now come from the weekly signed seed
 * catalog and the public name lists.
 */
export function boardToCompany(board: {
  ats: string;
  ident: string;
  token?: string;
  name: string;
}): Company {
  if (board.ats === "comeet") {
    return { name: board.name, source: "comeet", uid: board.ident, token: board.token };
  }
  return { name: board.name, source: board.ats, slug: board.ident };
}
