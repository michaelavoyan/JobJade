/** Provider-owned hooks consumed by generic engine orchestration. */
import type { Company } from "../config.ts";
import { comeetPositionsUrl, checkComeetSeedHealth, validateComeetSeed } from "./comeet.ts";
import { greenhouseJobsUrl } from "./greenhouse.ts";
import { leverPostingsUrl } from "./lever.ts";
import { ashbyBoardUrl } from "./ashby.ts";
import { workableWidgetUrl } from "./workable.ts";
import {
  normalizeHibobTenant,
  hibobJobAdUrl,
  checkHibobSeedHealth,
  validateHibobSeed,
} from "./hibob.ts";
import { remoteokFeedUrl } from "./remoteok.ts";
import { smartRecruitersPostingsUrl } from "./smartrecruiters.ts";
import {
  parseWorkdaySlug,
  workdayListUrl,
  checkWorkdaySeedHealth,
  validateWorkdaySeed,
} from "./workday.ts";

export interface SeedBoard {
  ats?: string;
  ident: string;
  token?: string;
  name?: string;
}

export interface SeedValidationInput {
  ident: string;
  token?: string;
}

export interface SeedHealthCheckContext {
  fetchFn: typeof fetch;
  timeoutMs: number;
  searchText: string;
}

export interface SeedHealthCheckResult {
  ok: boolean;
  roles?: number;
  totalRoles?: number;
  status?: number;
  error?: string;
}

export type SeedHealthChecker = (
  board: SeedBoard,
  ctx: SeedHealthCheckContext,
) => Promise<SeedHealthCheckResult>;

export type SeedValidator = (entry: SeedValidationInput) => string | null;

/** Canonical API URL for a stored company, built by the owning provider modules. */
export const PROVIDER_API_URLS: Readonly<Record<string, (company: Company) => string>> = {
  comeet: (company) => comeetPositionsUrl(company.uid ?? "", company.token ?? ""),
  greenhouse: (company) => greenhouseJobsUrl(company.slug ?? ""),
  lever: (company) => leverPostingsUrl(company.slug ?? ""),
  ashby: (company) => ashbyBoardUrl(company.slug ?? "", true),
  workable: (company) => workableWidgetUrl(company.slug ?? ""),
  hibob: (company) => {
    const tenant = normalizeHibobTenant(company.slug ?? "");
    return tenant ? hibobJobAdUrl(tenant) : "";
  },
  remoteok: () => remoteokFeedUrl(),
  smartrecruiters: (company) => smartRecruitersPostingsUrl(company.slug ?? ""),
  workday: (company) => {
    const board = parseWorkdaySlug(company.slug ?? "");
    return board ? workdayListUrl(board) : "";
  },
};

/** Provider-specific stored-board conversions; generic callers default to slug. */
export const BOARD_COMPANY_MAPPERS: Readonly<
  Record<string, (board: { name: string; ident: string; token?: string }) => Company>
> = {
  comeet: (board) => ({
    name: board.name,
    source: "comeet",
    ident: board.ident,
    uid: board.ident,
    token: board.token,
  }),
};

/** Provider-owned seed locator validation. */
export const SEED_VALIDATORS: Readonly<Record<string, SeedValidator>> = {
  comeet: validateComeetSeed,
  hibob: validateHibobSeed,
  workday: validateWorkdaySeed,
};

/** Provider-owned live seed-health checks. */
export const SEED_HEALTH_CHECKERS: Readonly<Record<string, SeedHealthChecker>> = {
  comeet: checkComeetSeedHealth,
  hibob: checkHibobSeedHealth,
  workday: checkWorkdaySeedHealth,
};
