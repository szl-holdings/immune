// TEST-ONLY harness key source (Kimi LAP97-DELTA2-20261209-81c3f7, the OPT1 delta).
// Ephemeral boot-scoped Ed25519 keypair held in memory; never persisted, never
// serialized to disk, never logged. A random boot identifier is embedded in every
// tag and verified on use, so tokens from a previous boot instance never verify
// (restart invalidation). NOT production trust: production key management stays
// GATED; the OPT2 injected-hook contract in src/ is primary.
// Note: the tag separator is "-" because the skeleton token format already uses
// "." as its payload/tag delimiter (see decodeAuthorityToken in authority.ts).

import { generateKeyPairSync, sign as edSign, verify as edVerify, randomBytes } from "node:crypto";
import type { Signer, Verifier } from "../src/authority.ts";

export interface HarnessKeys {
  bootId: string; // public identifier of this boot instance (not secret material)
  sign: Signer;
  verify: Verifier;
}

export function createEphemeralHarnessKeys(): HarnessKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const bootId = randomBytes(16).toString("hex");
  const sign: Signer = (payloadJson: string) => {
    const sig = edSign(null, Buffer.from(payloadJson, "utf8"), privateKey);
    return bootId + "-" + sig.toString("hex");
  };
  const verify: Verifier = (payloadJson: string, tag: string) => {
    if (typeof tag !== "string" || !tag.includes("-")) return false;
    const sep = tag.indexOf("-");
    const tagBoot = tag.slice(0, sep);
    const sigHex = tag.slice(sep + 1);
    if (tagBoot !== bootId) return false; // restart invalidation
    try {
      return edVerify(null, Buffer.from(payloadJson, "utf8"), publicKey, Buffer.from(sigHex, "hex"));
    } catch {
      return false;
    }
  };
  return { bootId, sign, verify };
}
