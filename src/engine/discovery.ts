import type { Company } from "./config.ts";
import { BOARD_COMPANY_MAPPERS } from "./ingest/provider-registry.ts";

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
  const mapper = BOARD_COMPANY_MAPPERS[board.ats];
  if (mapper) return mapper(board);
  return { name: board.name, source: board.ats, ident: board.ident, slug: board.ident };
}
