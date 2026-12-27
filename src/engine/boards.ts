import type { Db } from "../storage/db.ts";
import {
  BOARD_RETIRE_RUNS,
  pruneSilentBoards,
  reviveBoards,
} from "../storage/db.ts";

/** Canonical board-locator validation shared by ingestion, seeds and health checks. */
export interface WorkdayBoard {
  host: string;
  tenant: string;
  site: string;
}

export function normalizeHibobTenant(value: string): string | null {
  const tenant = value.trim().toLowerCase();
  if (tenant.length > 63) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(tenant)) return null;
  return tenant;
}

/**
 * A Workday board is a host/site pair. The host carries tenant and pod; the
 * site path is a single safe segment. Every consumer uses this parser.
 */
export function parseWorkdaySlug(slug: string): WorkdayBoard | null {
  const cut = slug.indexOf("/");
  if (cut < 1) return null;
  const host = slug.slice(0, cut).toLowerCase();
  const site = slug.slice(cut + 1).replace(/^\/+|\/+$/g, "");
  const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(wd\d+)\.myworkdayjobs\.com$/.exec(host);
  if (!match) return null;
  if (!site || !/^[A-Za-z0-9._-]+$/.test(site) || site === "." || site === "..") return null;
  return { host, tenant: match[1], site };
}

export interface BoardPruneResult {
  disabled: string[];
  kept: number;
  retireRuns: number;
}

/** Disable boards whose recorded feed history is a dead feed. */
export function pruneBoards(db: Db): BoardPruneResult {
  return { ...pruneSilentBoards(db), retireRuns: BOARD_RETIRE_RUNS };
}

export interface BoardReviveResult {
  revived: number;
}

/** Revive one named board or every retired board. */
export function reviveRetiredBoards(db: Db, target: { all: true } | { name: string }): BoardReviveResult {
  return { revived: reviveBoards(db, "all" in target ? undefined : target.name) };
}
