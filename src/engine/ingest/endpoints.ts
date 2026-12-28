import type { Company } from "../config.ts";
import { PROVIDER_API_URLS } from "./provider-registry.ts";

/** Canonical API URL for a stored company, built by the owning provider modules. */
export function apiUrl(company: Company): string {
  return PROVIDER_API_URLS[company.source]?.(company) ?? "";
}
