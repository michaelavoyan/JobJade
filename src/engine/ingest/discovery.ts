import type { DiscoveryProbe } from "./discovery-probe.ts";
import { probeGreenhouseSlug } from "./greenhouse.ts";
import { probeAshbySlug } from "./ashby.ts";
import { probeLeverSlug } from "./lever.ts";
import { probeSmartRecruitersSlug } from "./smartrecruiters.ts";
import { probeHibobSlug } from "./hibob.ts";

/** Provider-owned slug probes in the order discovery tries them per slug. */
export const DISCOVERY_PROBES: readonly DiscoveryProbe[] = [
  probeGreenhouseSlug,
  probeAshbySlug,
  probeLeverSlug,
  probeSmartRecruitersSlug,
  probeHibobSlug,
];
