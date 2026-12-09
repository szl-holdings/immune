// Ledger coupling and canonical encoding, per contract sections 3 and 5 F6.
// OFFLINE SKELETON: pure helpers. The ledger itself is NOT stored here.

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