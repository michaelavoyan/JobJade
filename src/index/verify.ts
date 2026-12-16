import { canonicalIndex, parseIndex, type CompanyIndex } from "./schema.ts";

function base64Bytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Verifies a signed index before anything from it is imported.
 *
 * A bad signature, an unknown version, an oversized list or a platform the
 * engine does not know all fail closed: the caller falls back to its own scan.
 */
export async function verifyIndex(
  payload: string,
  signature: string,
  publicKey: string,
  options: { market?: string; maxAgeMs?: number; now?: number } = {},
): Promise<CompanyIndex> {
  if (!publicKey) throw new Error("no index public key in this build");
  const index = parseIndex(JSON.parse(payload) as unknown);

  // The signature covers the canonical form, not the formatting on the wire.
  const canonical = canonicalIndex(index);
  const key = await crypto.subtle.importKey(
    "raw",
    base64Bytes(publicKey),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "Ed25519",
    key,
    base64Bytes(signature),
    new TextEncoder().encode(canonical),
  );
  if (!ok) throw new Error("the index signature does not match");
  if (
    options.market &&
    index.market.toUpperCase() !== options.market.toUpperCase()
  ) {
    throw new Error("the index is for another market");
  }
  if (options.maxAgeMs !== undefined) {
    const now = options.now ?? Date.now();
    const built = Date.parse(index.builtAt);
    if (now - built > options.maxAgeMs) throw new Error("the index is too old");
    if (built - now > 24 * 60 * 60 * 1000) throw new Error("the index build date is in the future");
  }
  return index;
}
