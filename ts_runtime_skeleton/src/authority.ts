// Authority interface, per contract section 2 (LAP 90, sha256 73138805).
// OFFLINE SKELETON: pure types and validators only. No network. No persistence.
// The loopback HTTP service itself is NOT implemented here (gated, see CONTRACT_GATE.md).

export const LANE_ID = "lane_immune88" as const;
export type LaneId = typeof LANE_ID;

export const ACTION_CLASSES = ["READ_ONLY", "EVOLVE", "FIRE"] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];

export const DENY_REASONS = [
  "ACTION_AUTHORITY_UNAVAILABLE",
  "LEDGER_MISMATCH",
  "NONCE_REPLAY",
  "SCOPE_EXCEEDED",
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];

// Contract 2 request shape.
export interface AdmitRequest {
  ledgerHeadHash: string; // canonical receipt reference: ledger hash at head
  ledgerSeq: number;      // seq of that receipt (>= 1)
  lane: LaneId;
  actionClass: ActionClass;
  nonce: string;
  wallClockMs: number;
}

export interface AuthorityTokenPayload {
  scope: ActionClass;
  ledgerHeadHash: string; // the ledger head the token was granted against (contract 3)
  expiresAtMs: number;
  nonce: string;
}

export type AdmitResponse =
  | { status: "admitted"; token: string; payload: AuthorityTokenPayload }
  | { status: "denied"; reason: DenyReason };

const HEX64 = /^[0-9a-f]{64}$/;

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; detail: string };

// Pure request validation (contract 2). Every malformed input is a denial at the caller.
export function validateAdmitRequest(raw: unknown): ValidationResult<AdmitRequest> {
  if (typeof raw !== "object" || raw === null) return { ok: false, detail: "request not an object" };
  const r = raw as Record<string, unknown>;
  if (typeof r.ledgerHeadHash !== "string" || !HEX64.test(r.ledgerHeadHash))
    return { ok: false, detail: "ledgerHeadHash must be 64 lowercase hex chars" };
  if (!Number.isSafeInteger(r.ledgerSeq) || (r.ledgerSeq as number) < 1)
    return { ok: false, detail: "ledgerSeq must be a safe integer >= 1" };
  if (r.lane !== LANE_ID) return { ok: false, detail: "lane must be lane_immune88" };
  if (!ACTION_CLASSES.includes(r.actionClass as ActionClass))
    return { ok: false, detail: "actionClass must be one of " + ACTION_CLASSES.join(",") };
  if (typeof r.nonce !== "string" || r.nonce.length === 0 || !/^[!-~]{1,256}$/.test(r.nonce))
    return { ok: false, detail: "nonce must be 1..256 printable non-space chars" };
  if (!Number.isSafeInteger(r.wallClockMs) || (r.wallClockMs as number) < 0)
    return { ok: false, detail: "wallClockMs must be a safe non-negative integer" };
  return {
    ok: true,
    value: {
      ledgerHeadHash: r.ledgerHeadHash as string,
      ledgerSeq: r.ledgerSeq as number,
      lane: LANE_ID,
      actionClass: r.actionClass as ActionClass,
      nonce: r.nonce as string,
      wallClockMs: r.wallClockMs as number,
    },
  };
}

// Token mint/verify with INJECTED integrity hooks. The skeleton carries no keys.
// Production signing lives in the gated TS runtime, not here.
export type Signer = (payloadJson: string) => string;
export type Verifier = (payloadJson: string, tag: string) => boolean;

export function encodeAuthorityToken(p: AuthorityTokenPayload, sign: Signer): string {
  const payloadJson = JSON.stringify([p.scope, p.ledgerHeadHash, p.expiresAtMs, p.nonce]);
  return Buffer.from(payloadJson, "utf8").toString("base64") + "." + sign(payloadJson);
}

export type DecodeResult =
  | { ok: true; payload: AuthorityTokenPayload }
  | { ok: false; reason: "TAMPERED_TOKEN" | "MALFORMED_TOKEN" };

// Contract 5 F5: a bad-signature token is treated exactly like F1 (runtime absent):
// the caller maps TAMPERED_TOKEN to denied/ACTION_AUTHORITY_UNAVAILABLE.
export function decodeAuthorityToken(token: unknown, verify: Verifier): DecodeResult {
  if (typeof token !== "string" || !token.includes(".")) return { ok: false, reason: "MALFORMED_TOKEN" };
  const b64 = token.slice(0, token.lastIndexOf("."));
  const tag = token.slice(token.lastIndexOf(".") + 1);
  let payloadJson: string;
  try {
    payloadJson = Buffer.from(b64, "base64").toString("utf8");
  } catch {
    return { ok: false, reason: "MALFORMED_TOKEN" };
  }
  if (!verify(payloadJson, tag)) return { ok: false, reason: "TAMPERED_TOKEN" };
  try {
    const arr = JSON.parse(payloadJson) as [ActionClass, string, number, string];
    const [scope, ledgerHeadHash, expiresAtMs, nonce] = arr;
    if (!ACTION_CLASSES.includes(scope) || !HEX64.test(ledgerHeadHash))
      return { ok: false, reason: "MALFORMED_TOKEN" };
    return { ok: true, payload: { scope, ledgerHeadHash, expiresAtMs, nonce } };
  } catch {
    return { ok: false, reason: "MALFORMED_TOKEN" };
  }
}

// Contract 3: no split-brain. The kernel refuses to act when its local head
// differs from the head the token was granted against.
export function headsCoupled(tokenHead: string, localHead: string): boolean {
  return typeof tokenHead === "string" && typeof localHead === "string" && tokenHead === localHead;
}

// Contract 2 scope: the token must cover the action class being attempted.
export function scopeCovers(tokenScope: ActionClass, attempted: ActionClass): boolean {
  return tokenScope === attempted;
}
