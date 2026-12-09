// Ledger coupling and canonical encoding, per contract sections 3 and 5 F6.
// OFFLINE SKELETON: pure helpers. The ledger itself is NOT stored here.

import { createHash } from "node:crypto";

export const CANONICAL_SEQ1_HASH =
  "3f9adc00"; // prefix only in the contract doc; full seq-1 hash pinned at the box gate

const HEX64 = /^[0-9a-f]{64}$/;
export function isHeadHash(s: unknown): boolean {
  return typeof s === "string" && HEX64.test(s);
}

// Contract 3: the runtime must verify the receipt chain (GENESIS..head) before admitting.
// The chain walk itself is gated (needs the real ledger); the head-coupling check is here.
export function verifyLedgerHead(localHead: string, expectedSeq1Hash: string): boolean {
  return isHeadHash(localHead) && isHeadHash(expectedSeq1Hash) && localHead === expectedSeq1Hash;
}

// Contract 5 F6: the canonical encoder refuses unsafe numerics before any append.
// Stringified numerics only (contract 7).
export type CanonicalResult = { ok: true; text: string } | { ok: false; reason: "UNSAFE_NUMERIC"; detail: string };

export function encodeCanonical(payload: Record<string, unknown>): CanonicalResult {
  const out: Record<string, string> = {};
  for (const key of Object.keys(payload).sort()) {
    const v = payload[key];
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return { ok: false, reason: "UNSAFE_NUMERIC", detail: key + " not finite" };
      if (!Number.isInteger(v) && !isSafeFloat(v))
        return { ok: false, reason: "UNSAFE_NUMERIC", detail: key + " unsafe float" };
      out[key] = v.toString();
    } else if (typeof v === "string" || typeof v === "boolean") {
      out[key] = v;
    } else if (v === null) {
      out[key] = "null";
    } else {
      return { ok: false, reason: "UNSAFE_NUMERIC", detail: key + " unsupported canonical type" };
    }
  }
  return { ok: true, text: JSON.stringify(out) };
}

function isSafeFloat(v: number): boolean {
  // Deterministic rule: a float is safe iff (a) its shortest representation
  // round-trips exactly through parseFloat, and (b) it carries at most 15
  // significant decimal digits. 15 is the IEEE-754 double guarantee: any decimal
  // of <= 15 significant digits parses back losslessly; 16-17 digit shortest
  // representations (e.g. 0.30000000000000004, the 0.1+0.2 artifact) are
  // precision artifacts and are refused.
  const s = v.toString();
  if (Number.parseFloat(s) !== v) return false;
  const mant = s.replace(/^[+-]/, "").split(/[eE]/)[0];
  const digits = mant.replace(".", "").replace(/^0+/, "");
  return digits.length > 0 && digits.length <= 15;
}

// Contract 5 F3: a failed or aborted action must NOT append a receipt.
export function shouldAppendReceipt(outcome: { status: string }): boolean {
  return outcome.status === "admitted";
}

// ===== LAP98 increment: receipt-chain walk, contract 3 (GENESIS..head) =====
// Rulings: Kimi LAP98-GREENLIGHT-20261209-9c4a02 A-then-B-GO; Kimi
// LAP98-DELTA-20261209-b3e75f DELTA-GO (base 48e61a4, additive-only). The chain
// is an IN-MEMORY verified structure: no persistence, no writes. GENESIS
// convention: the all-zero hash stands in for the contract genesis; the real
// genesis hash is pinned at the box gate, same disclosure pattern as
// CANONICAL_SEQ1_HASH above.

export const GENESIS_HASH = "0".repeat(64);

export interface ChainReceipt {
  seq: number;                       // 1..n, contiguous
  prevHash: string;                  // hash of the previous receipt (GENESIS for seq 1)
  payload: Record<string, unknown>;  // flat canonical-safe fields only (contract 7)
}

export type ChainVerification =
  | { ok: true; headHash: string; length: number }
  | { ok: false; reason: "EMPTY_CHAIN" | "LINK_MISMATCH" | "SEQ_MISMATCH" | "HASH_MISMATCH" | "UNSAFE_NUMERIC" | "RESERVED_KEY"; detail: string };

export type ReceiptTextResult =
  | { ok: true; text: string }
  | { ok: false; reason: "UNSAFE_NUMERIC" | "RESERVED_KEY"; detail: string };

// Canonical text of one receipt; unsafe numerics and reserved keys are refused.
export function receiptCanonicalText(r: ChainReceipt): ReceiptTextResult {
  for (const k of Object.keys(r.payload)) {
    if (k === "seq" || k === "prevHash") {
      return { ok: false, reason: "RESERVED_KEY", detail: "payload key " + k + " is reserved" };
    }
  }
  const enc = encodeCanonical({ seq: r.seq, prevHash: r.prevHash, ...r.payload });
  if (!enc.ok) return { ok: false, reason: "UNSAFE_NUMERIC", detail: enc.detail };
  return { ok: true, text: enc.text };
}

export function computeReceiptHash(r: ChainReceipt): string | null {
  const t = receiptCanonicalText(r);
  if (!t.ok) return null;
  return createHash("sha256").update(t.text, "utf8").digest("hex");
}

// Build a valid chain from flat payloads (helper; null on any unsafe payload).
export function buildChain(payloads: Record<string, unknown>[]): ChainReceipt[] | null {
  const out: ChainReceipt[] = [];
  let prev = GENESIS_HASH;
  for (let i = 0; i < payloads.length; i++) {
    const r: ChainReceipt = { seq: i + 1, prevHash: prev, payload: payloads[i] };
    const h = computeReceiptHash(r);
    if (h === null) return null;
    out.push(r);
    prev = h;
  }
  return out;
}

// Contract 3: verify the receipt chain GENESIS..head before admitting.
// Fail-closed with typed reasons; optional expectedHeadHash anchors the head
// so a tampered LAST receipt is caught (internal tampering is caught by linkage).
export function verifyChain(receipts: readonly ChainReceipt[], expectedHeadHash?: string): ChainVerification {
  if (receipts.length === 0) return { ok: false, reason: "EMPTY_CHAIN", detail: "no receipts" };
  let prev = GENESIS_HASH;
  let lastHash = "";
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    if (r.seq !== i + 1) return { ok: false, reason: "SEQ_MISMATCH", detail: "index " + i + " has seq " + String(r.seq) };
    if (r.prevHash !== prev) return { ok: false, reason: "LINK_MISMATCH", detail: "index " + i + " does not chain to previous hash" };
    const t = receiptCanonicalText(r);
    if (!t.ok) return { ok: false, reason: t.reason, detail: t.detail };
    lastHash = createHash("sha256").update(t.text, "utf8").digest("hex");
    prev = lastHash;
  }
  if (expectedHeadHash !== undefined && expectedHeadHash !== lastHash) {
    return { ok: false, reason: "HASH_MISMATCH", detail: "recomputed head does not equal expected head" };
  }
  return { ok: true, headHash: lastHash, length: receipts.length };
}
