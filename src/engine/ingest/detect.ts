import type { Company } from "../config.ts";
import { detectGreenhouse } from "./greenhouse.ts";
import { detectLever } from "./lever.ts";
import { detectAshby } from "./ashby.ts";
import { detectWorkday } from "./workday.ts";
import { detectComeet } from "./comeet.ts";
import { detectWorkable } from "./workable.ts";

export interface Detection {
  company: Company;
  note?: string;
}

export type ProviderDetector = (
  url: URL,
  name?: string,
) => Detection | null | Promise<Detection | null>;

/** Provider-owned URL detectors in the order manual discovery tries them. */
export const PROVIDER_DETECTORS: readonly ProviderDetector[] = [
  detectGreenhouse,
  detectLever,
  detectAshby,
  detectWorkday,
  detectComeet,
  detectWorkable,
];
