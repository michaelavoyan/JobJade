import { unzipSync } from "fflate";

export interface UnzipBounds {
  maxEntries: number;
  maxUncompressedBytes: number;
}

/** Unzip only allowlisted entries, enforcing entry-count and unpacked-byte caps. */
export function unzipBounded(
  bytes: Uint8Array,
  allowed: ReadonlySet<string>,
  bounds: UnzipBounds,
): Record<string, Uint8Array> {
  let count = 0;
  let total = 0;
  return unzipSync(bytes, {
    filter: (file) => {
      count += 1;
      if (count > bounds.maxEntries) throw new Error("too many archive entries");
      total += file.originalSize;
      if (total > bounds.maxUncompressedBytes) throw new Error("archive expands too large");
      return allowed.has(file.name);
    },
  });
}
