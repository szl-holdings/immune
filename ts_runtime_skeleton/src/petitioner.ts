// Kernel petitioner client decision core, per contract sections 2 and 5.
// OFFLINE SKELETON: the kernel NEVER holds action authority locally. This module only
// classifies outcomes of an admit attempt. No HTTP here; the transport call is gated.

import {
  type ActionClass, type AdmitResponse, type AuthorityTokenPayload, type DecodeResult,
  decodeAuthorityToken, headsCoupled, scopeCovers, type Verifier,
} from "./authority.ts";
import { shouldAppendReceipt } from "./ledger.ts";

export const ACTION_AUTHORITY_UNAVAILABLE_BLOCKER = "ACTION_AUTHORITY_UNAVAILABLE";

// Contract 2 fail-closed rule: any transport error, timeout, or parse failure = denied.
// No local fallback, no cached authority, no retry-with-stale.
export function transportDenied(): AdmitResponse {
  return { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" };
}

// Contract 5 F5: a tampered token is treated exactly like F1 (runtime absent).
export function fromDecodeResult(d: DecodeResult): AdmitResponse {
  return { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" };
}

export interface PetitionerContext {
  nowMs: number;
  localHeadHash: string;
  seenNonces: ReadonlySet<string>;
  verify: Verifier;
}

export type PetitionerOutcome = {
  response: AdmitResponse;
  appendReceipt: boolean; // contract 5 F3 / 7: only a used grant appends
  blockers: string[];
};

// Full pure adjudication of one admit attempt, mirroring the kernel's decision.
export function adjudicateAdmit(
  token: unknown,
  attempted: ActionClass,
  ctx: PetitionerContext,
): PetitionerOutcome {
  const decoded = decodeAuthorityToken(token, ctx.verify);
  if (!decoded.ok) {
    return { response: fromDecodeResult(decoded), appendReceipt: false, blockers: [ACTION_AUTHORITY_UNAVAILABLE_BLOCKER] };
  }
  const p: AuthorityTokenPayload = decoded.payload;
  const blockers: string[] = [];
  if (ctx.seenNonces.has(p.nonce)) {
    // Contract 5 F4: nonce replay -> denied, replay logged, alert raised.
    return { response: { status: "denied", reason: "NONCE_REPLAY" }, appendReceipt: false, blockers: ["NONCE_REPLAY"] };
  }
  if (!headsCoupled(p.ledgerHeadHash, ctx.localHeadHash)) {
    // Contract 5 F2 / 3: ledger head mismatch -> denied, no split-brain writes.
    return { response: { status: "denied", reason: "LEDGER_MISMATCH" }, appendReceipt: false, blockers: ["LEDGER_MISMATCH"] };
  }
  if (!scopeCovers(p.scope, attempted)) {
    // Contract 2: SCOPE_EXCEEDED.
    return { response: { status: "denied", reason: "SCOPE_EXCEEDED" }, appendReceipt: false, blockers: ["SCOPE_EXCEEDED"] };
  }
  if (ctx.nowMs >= p.expiresAtMs) {
    // Contract 5 F3: expired mid-window -> action aborted, receipt not appended, honest disclosure.
    return {
      response: { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" },
      appendReceipt: false,
      blockers: ["EXPIRED_TOKEN", ACTION_AUTHORITY_UNAVAILABLE_BLOCKER],
    };
  }
  const response: AdmitResponse = { status: "admitted", token: String(token), payload: p };
  return { response, appendReceipt: shouldAppendReceipt(response), blockers: [] };
}
