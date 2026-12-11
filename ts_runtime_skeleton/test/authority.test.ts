// Test battery per contract section 6 (T1..T8) and section 5 (F1..F6).
// Test harness only: deterministic injected signer/verifier, injected clock.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  validateAdmitRequest, encodeAuthorityToken, decodeAuthorityToken,
  type ActionClass, type AdmitRequest, type AuthorityTokenPayload,
} from "../src/authority.ts";
import { encodeCanonical, shouldAppendReceipt } from "../src/ledger.ts";
import { computeReadyz, HONEST_READ_ONLY_STATE } from "../src/readiness.ts";
import { adjudicateAdmit, transportDenied } from "../src/petitioner.ts";
import { newBoot } from "../src/nonce.ts";

// Deterministic test double for the gated production signer/verifier.
const KEY = "test-only-injected-key";
const sign = (j: string) => createHash("sha256").update(KEY + j).digest("hex");
const verify = (j: string, tag: string) => sign(j) === tag;

const HEAD = "3f9adc00" + "a".repeat(56).slice(0, 56);
const LOCAL_HEAD = HEAD; // matches local ledger head
const OTHER_HEAD = "b".repeat(64);

const validRequest: AdmitRequest = {
  ledgerHeadHash: HEAD, ledgerSeq: 1, lane: "lane_immune88",
  actionClass: "READ_ONLY", nonce: "N1", wallClockMs: 1000,
};
const NOW = 10_000;
const validPayload: AuthorityTokenPayload = {
  scope: "READ_ONLY", ledgerHeadHash: HEAD, expiresAtMs: 20_000, nonce: "bootnonce1",
};

test("T1 (contract 6 T1, clauses 2/3/4): admit happy path -> authority_ready, readyz 200 READY (test harness only)", () => {
  const v = validateAdmitRequest(validRequest);
  assert.equal(v.ok, true);
  const token = encodeAuthorityToken(validPayload, sign);
  const out = adjudicateAdmit(token, "READ_ONLY", {
    nowMs: NOW, localHeadHash: LOCAL_HEAD, seenNonces: new Set(), verify,
  });
  assert.equal(out.response.status, "admitted");
  assert.equal(out.appendReceipt, true);
  assert.equal(out.blockers.length, 0);
  const readyz = computeReadyz({
    runtimeReady: true, readReady: true,
    authority: { authorityReady: true, blockers: [] },
  });
  assert.deepEqual(readyz, { code: 200, status: "READY" });
});

test("T1b (contract 2 request shape): malformed inputs are each refused", () => {
  const bad: unknown[] = [
    null, "string",
    { ...validRequest, ledgerHeadHash: "XYZ" },
    { ...validRequest, ledgerSeq: 0 },
    { ...validRequest, ledgerSeq: 1.5 },
    { ...validRequest, lane: "lane_other" },
    { ...validRequest, actionClass: "DELETE" },
    { ...validRequest, nonce: "" },
    { ...validRequest, nonce: "has space" },
    { ...validRequest, wallClockMs: -1 },
    { ...validRequest, wallClockMs: 1.5 },
  ];
  for (const b of bad) {
    const v = validateAdmitRequest(b);
    assert.equal(v.ok, false, JSON.stringify(b));
  }
});

test("F1 (contract 5 F1): runtime absent -> denied, blocker unchanged", () => {
  const resp = transportDenied(); // connection refused is classified here
  assert.deepEqual(resp, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
  const readyz = computeReadyz(HONEST_READ_ONLY_STATE);
  assert.equal(readyz.code, 503);
  assert.ok(readyz.blockers.includes("ACTION_AUTHORITY_UNAVAILABLE"));
});

test("F2 (contract 5 F2/3): ledger head mismatch -> denied LEDGER_MISMATCH, no split-brain", () => {
  const token = encodeAuthorityToken({ ...validPayload, ledgerHeadHash: OTHER_HEAD }, sign);
  const out = adjudicateAdmit(token, "READ_ONLY", {
    nowMs: NOW, localHeadHash: LOCAL_HEAD, seenNonces: new Set(), verify,
  });
  assert.deepEqual(out.response, { status: "denied", reason: "LEDGER_MISMATCH" });
  assert.equal(out.appendReceipt, false);
});

test("F3 (contract 5 F3): token expired mid-window -> action aborted, receipt NOT appended", () => {
  const token = encodeAuthorityToken({ ...validPayload, expiresAtMs: NOW }, sign);
  const out = adjudicateAdmit(token, "READ_ONLY", {
    nowMs: NOW, localHeadHash: LOCAL_HEAD, seenNonces: new Set(), verify,
  });
  assert.equal(out.response.status, "denied");
  assert.equal(out.appendReceipt, false);
  assert.ok(out.blockers.includes("EXPIRED_TOKEN"));
  const readyz = computeReadyz({
    runtimeReady: true, readReady: true,
    authority: { authorityReady: false, blockers: out.blockers },
  });
  assert.equal(readyz.code, 503);
});

test("F4 (contract 5 F4): nonce replay -> denied NONCE_REPLAY", () => {
  const token = encodeAuthorityToken(validPayload, sign);
  const seen = new Set(["bootnonce1"]);
  const out = adjudicateAdmit(token, "READ_ONLY", {
    nowMs: NOW, localHeadHash: LOCAL_HEAD, seenNonces: seen, verify,
  });
  assert.deepEqual(out.response, { status: "denied", reason: "NONCE_REPLAY" });
  assert.equal(out.appendReceipt, false);
});

test("F5 (contract 5 F5): tampered token -> denied, treated as F1", () => {
  const token = encodeAuthorityToken(validPayload, sign);
  const tampered = token.slice(0, -2) + "ff";
  const out = adjudicateAdmit(tampered, "READ_ONLY", {
    nowMs: NOW, localHeadHash: LOCAL_HEAD, seenNonces: new Set(), verify,
  });
  assert.deepEqual(out.response, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
  assert.equal(out.appendReceipt, false);
});

test("F6 (contract 5 F6): canonical encoder rejects unsafe numerics before append", () => {
  const bad: Record<string, unknown>[] = [
    { loss: NaN }, { loss: Infinity }, { v: 0.30000000000000004 },
    { nested: { deep: 1 } },
  ];
  for (const p of bad) {
    const r = encodeCanonical(p);
    assert.equal(r.ok, false, JSON.stringify(p));
  }
  const good = encodeCanonical({ seq: 2, energy_j: 293.117, ok: true, note: "x" });
  assert.equal(good.ok, true);
  if (good.ok) {
    const parsed = JSON.parse(good.text);
    assert.equal(parsed.energy_j, "293.117"); // stringified numerics per contract 7
  }
  assert.equal(shouldAppendReceipt({ status: "denied" }), false);
  assert.equal(shouldAppendReceipt({ status: "admitted" }), true);
});

test("SCOPE (contract 2): FIRE attempted on READ_ONLY token -> SCOPE_EXCEEDED", () => {
  const token = encodeAuthorityToken(validPayload, sign);
  const attempted: ActionClass = "FIRE";
  const out = adjudicateAdmit(token, attempted, {
    nowMs: NOW, localHeadHash: LOCAL_HEAD, seenNonces: new Set(), verify,
  });
  assert.deepEqual(out.response, { status: "denied", reason: "SCOPE_EXCEEDED" });
});

test("T7 (contract 6 T7): admitted state does not survive restart; fresh nonce each boot", () => {
  const boot1 = newBoot();
  const boot2 = newBoot();
  assert.equal(boot1.seenNonces.size, 0);
  assert.equal(boot2.seenNonces.size, 0);
  const n1 = boot1.freshNonce();
  const n2 = boot2.freshNonce();
  assert.notEqual(n1, n2);
  boot1.seenNonces.add(n1);
  assert.equal(boot1.seenNonces.has(n1), true);
  assert.equal(boot2.seenNonces.has(n1), false); // replay protection is boot-scoped
});

test("MALFORMED_TOKEN (contract 5 F5 equivalence): garbage token -> F1-class denial", () => {
  const out = adjudicateAdmit("not-a-token", "READ_ONLY", {
    nowMs: NOW, localHeadHash: LOCAL_HEAD, seenNonces: new Set(), verify,
  });
  assert.deepEqual(out.response, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
});
