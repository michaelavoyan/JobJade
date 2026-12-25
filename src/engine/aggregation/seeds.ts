/**
 * Curated public board seeds for ATS platforms that cannot be discovered from
 * a company name alone (Comeet and Workday).
 *
 * The seed file contains only public board locators: Comeet's public company
 * token and Workday's public host/site pair. No private keys or credentials
 * belong here. The build verifies and records every seed before signing the
 * serving index.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ATS_NAMES } from "../../index/schema.ts";
import type { CatalogBoardInput } from "./catalog.ts";

const ROOT = resolve(import.meta.dirname, "../../..");

export function seedFilePath(market: string): string {
  return resolve(ROOT, "seeds", `${market.toLowerCase()}-boards.json`);
}

function workdayIdentValid(ident: string): boolean {
  const cut = ident.indexOf("/");
  if (cut < 1) return false;
  const host = ident.slice(0, cut).toLowerCase();
  const site = ident.slice(cut + 1).trim();
  return /^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(host) && Boolean(site);
}

export function loadSeedBoards(market: string, path = seedFilePath(market)): CatalogBoardInput[] {
  if (!existsSync(path)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`${path}: invalid JSON: ${(error as Error).message}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${path}: seed file must be an array`);

  const out: CatalogBoardInput[] = [];
  const seen = new Set<string>();
  parsed.forEach((raw, index) => {
    if (!raw || typeof raw !== "object") throw new Error(`${path}[${index}]: entry must be an object`);
    const item = raw as Record<string, unknown>;
    const ats = typeof item.ats === "string" ? item.ats.trim().toLowerCase() : "";
    const ident = typeof item.ident === "string" ? item.ident.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const token = typeof item.token === "string" ? item.token.trim() : "";
    if (!(ATS_NAMES as readonly string[]).includes(ats)) {
      throw new Error(`${path}[${index}]: unknown ats "${ats}"`);
    }
    if (!ident || !name) throw new Error(`${path}[${index}]: ident and name are required`);
    if (ats === "comeet" && !token) {
      throw new Error(`${path}[${index}]: comeet entry needs its public company token`);
    }
    if (ats === "workday" && !workdayIdentValid(ident)) {
      throw new Error(`${path}[${index}]: workday ident must be host/site`);
    }
    if (ats === "hibob" && !/^[a-z0-9][a-z0-9-]*$/i.test(ident)) {
      throw new Error(`${path}[${index}]: hibob ident must be a tenant slug`);
    }
    const key = `${ats}:${ident}`;
    if (seen.has(key)) throw new Error(`${path}[${index}]: duplicate board ${key}`);
    seen.add(key);
    out.push({
      ats,
      ident,
      name,
      ...(token ? { token } : {}),
    });
  });
  return out;
}
