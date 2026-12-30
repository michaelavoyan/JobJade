/** Provider scheduler limits and host rules; generic scheduling consumes this registry. */
import type { KeyLimit } from "./concurrency.ts";
import { FEED_PROXY_DESCRIPTORS } from "../shared/provider-proxies.ts";
import { WORKDAY_SCHEDULER } from "./ingest/workday-board.ts";

export interface ProviderSchedulerDescriptor {
  key: string;
  defaults: KeyLimit;
  env?: { name: string; min: number; max: number; startMax?: number };
  matchesHost?: (host: string) => boolean;
}

export const PROVIDER_SCHEDULERS: readonly ProviderSchedulerDescriptor[] = [
  WORKDAY_SCHEDULER,
  ...FEED_PROXY_DESCRIPTORS.map((descriptor) => ({
    key: descriptor.schedulerKey,
    defaults: descriptor.scheduler,
  })),
];
