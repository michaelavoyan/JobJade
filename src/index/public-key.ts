declare const __INDEX_PUBLIC_KEY__: string;

/**
 * The Ed25519 public key compiled into the page.
 *
 * It is not fetched at runtime: a key delivered by the same response that
 * carries the index would prove nothing. An empty value means this build has no
 * shared index (the local-first site), and verification fails closed.
 */
export const INDEX_PUBLIC_KEY =
  typeof __INDEX_PUBLIC_KEY__ === "string" ? __INDEX_PUBLIC_KEY__ : "";
