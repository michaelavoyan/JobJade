import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { canonicalIndex, type CompanyIndex } from "./schema.ts";

/**
 * Signs the index with the Ed25519 private key held by the build job.
 *
 * The signature covers the canonical bytes only, so the browser can verify the
 * exact string it receives without trusting the server that sent it.
 */
export function signIndex(index: CompanyIndex, privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem);
  const signature = sign(null, Buffer.from(canonicalIndex(index), "utf8"), key);
  return signature.toString("base64");
}

/** The raw 32-byte public key, base64, for the browser build. */
export function publicKeyFrom(privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem);
  const publicKey = createPublicKey(key);
  const raw = publicKey.export({ format: "der", type: "spki" });
  // Ed25519 SPKI is 12 bytes of header followed by the 32-byte key.
  return Buffer.from(raw).subarray(-32).toString("base64");
}
