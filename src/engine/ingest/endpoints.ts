import type { Company } from "../config.ts";
import { normalizeHibobTenant, parseWorkdaySlug } from "../boards.ts";
import { ashbyBoardUrl } from "./ashby.ts";
import { comeetPositionsUrl } from "./comeet.ts";
import { greenhouseJobsUrl } from "./greenhouse.ts";
import { hibobJobAdUrl } from "./hibob.ts";
import { leverPostingsUrl } from "./lever.ts";
import { remoteokFeedUrl } from "./remoteok.ts";
import { smartRecruitersPostingsUrl } from "./smartrecruiters.ts";
import { workableWidgetUrl } from "./workable.ts";
import { workdayListUrl } from "./workday.ts";

/** Canonical API URL for a stored company, built by the owning provider modules. */
export function apiUrl(company: Company): string {
  switch (company.source) {
    case "comeet":
      return comeetPositionsUrl(company.uid ?? "", company.token ?? "");
    case "greenhouse":
      return greenhouseJobsUrl(company.slug ?? "");
    case "lever":
      return leverPostingsUrl(company.slug ?? "");
    case "ashby":
      return ashbyBoardUrl(company.slug ?? "", true);
    case "workable":
      return workableWidgetUrl(company.slug ?? "");
    case "hibob": {
      const tenant = normalizeHibobTenant(company.slug ?? "");
      return tenant ? hibobJobAdUrl(tenant) : "";
    }
    case "remoteok":
      return remoteokFeedUrl();
    case "smartrecruiters":
      return smartRecruitersPostingsUrl(company.slug ?? "");
    case "workday": {
      const board = parseWorkdaySlug(company.slug ?? "");
      return board ? workdayListUrl(board) : "";
    }
    default:
      return "";
  }
}
