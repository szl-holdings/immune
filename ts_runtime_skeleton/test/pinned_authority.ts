// A4 pinned-key channel (LAP103I, Kimi OPSWIRE nonce SZL-KIMI-LAP103I-OPSWIRE-7d31a9c4e2f8 R1a/R2-2).
// TEST-ONLY layer, additive on top of LAP97/98. Implements CROSS_PROCESS_KEY_DISTRIBUTION.md
// for the test harness: the ephemeral boot-scoped Ed25519 keypair is generated in memory exactly as
// before (createEphemeralHarnessKeys), and the PUBLIC key is published through an independent pinned
// file so that a SEPARATE PROCESS (python kernel petitioner / GPU router / operator client) can verify
// tokens cryptographically instead of structurally. Private key never leaves memory. The pin file is
// the trust anchor for the test harness (TOFU audit exists but cannot override the pin).

import { createHash, randomBytes, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";
import * as fs from "node:fs";
import type { Signer, Verifier } from "../src/authority.ts";

export interface PinFile {
  version: number;
  algo: string;
  boot_id: string;
  pubkey_spki_hex: string;
  fingerprint: string;
  pinned_at: string;
}

export interface PinnedHarness {
  bootId: string;
  sign: Signer;
  verify: Verifier;
  pin: PinFile;
}

export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

export function createPinnedHarnessKeys(): PinnedHarness {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const bootId = randomBytes(16).toString("hex");
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const pin: PinFile = {
    version: 1,
    algo: "ed25519",
    boot_id: bootId,
    pubkey_spki_hex: spki.toString("hex"),
    fingerprint: sha256Hex(spki.toString("hex")),
    pinned_at: new Date().toISOString(),
  };
  const sign: Signer = (payloadJson: string) => {
    const sig = edSign(null, Buffer.from(payloadJson, "utf8"), privateKey);
    return bootId + "-" + sig.toString("hex");
  };
  const verify: Verifier = (payloadJson: string, tag: string) => {
    return verifyWithPin(payloadJson, tag, pin);
  };
  return { bootId, sign, verify, pin };
}

export function writePin(pin: PinFile, pinPath: string): void {
  const dir = pinPath.slice(0, pinPath.lastIndexOf("/"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(pinPath, JSON.stringify(pin, null, 1), "utf8");
}

export function readPin(pinPath: string): PinFile {
  const raw = JSON.parse(fs.readFileSync(pinPath, "utf8"));
  if (raw.version !== 1 || raw.algo !== "ed25519" || typeof raw.boot_id !== "string" ||
      typeof raw.pubkey_spki_hex !== "string" || typeof raw.fingerprint !== "string") {
    throw new Error("PIN_MALFORMED");
  }
  return raw as PinFile;
}

export function verifyWithPin(payloadJson: string, tag: string, pin: PinFile): boolean {
  if (typeof tag !== "string") return false;
  const sep = tag.indexOf("-");
  if (sep < 0) return false;
  const tagBoot = tag.slice(0, sep);
  const sigHex = tag.slice(sep + 1);
  if (tagBoot !== pin.boot_id) return false;
  if (sha256Hex(pin.pubkey_spki_hex) !== pin.fingerprint) return false;
  try {
    const pub = createPublicKey({ key: Buffer.from(pin.pubkey_spki_hex, "hex"), format: "der", type: "spki" });
    return edVerify(null, Buffer.from(payloadJson, "utf8"), pub, Buffer.from(sigHex, "hex"));
  } catch {
    return false;
  }
}
