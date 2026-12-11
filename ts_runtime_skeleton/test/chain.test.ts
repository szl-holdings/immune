// Receipt-chain walk battery, LAP98 increment (contract 3: GENESIS..head).
// Every named test demonstrates REFUSAL or CONTAINMENT except the CH1 and CH10
// anchors. Rulings: Kimi LAP98-GREENLIGHT-20261209-9c4a02 A-then-B-GO; Kimi
// LAP98-DELTA-20261209-b3e75f DELTA-GO (additive-only, base 48e61a4).
import test from "node:test";
import assert from "node:assert/strict";
import {
  GENESIS_HASH, buildChain, verifyChain, computeReceiptHash, type ChainReceipt,
} from "../src/ledger.ts";
import { createAuthorityService } from "../src/service.ts";
import { petitionAdmit } from "../src/petitioner_client.ts";
import { createEphemeralHarnessKeys } from "./harness_keys.ts";
import type { AdmitRequest } from "../src/authority.ts";

const P = (i: number): Record<string, unknown> => ({ action: "step_" + i, energy_j: 1.5, ok: true });

function validRequest(head: string, nonce: string): AdmitRequest {
  return { ledgerHeadHash: head, ledgerSeq: 3, lane: "lane_immune88", actionClass: "READ_ONLY", nonce, wallClockMs: 1000 };
}

test("CH1 anchor: a valid 3-receipt chain verifies GENESIS..head", () => {
  const chain = buildChain([P(1), P(2), P(3)]);
  assert.notEqual(chain, null);
  const v = verifyChain(chain as ChainReceipt[]);
  assert.equal(v.ok, true);
  if (v.ok) {
    assert.equal(v.length, 3);
    assert.equal(v.headHash, computeReceiptHash((chain as ChainReceipt[])[2]));
    assert.notEqual(v.headHash, GENESIS_HASH);
  }
});

test("CH2: tampered middle payload breaks the link at the next receipt", () => {
  const chain = buildChain([P(1), P(2), P(3)]) as ChainReceipt[];
  chain[1].payload.action = "tampered";
  const v = verifyChain(chain);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "LINK_MISMATCH");
});

test("CH2b: tampered last payload detected against the expected head", () => {
  const chain = buildChain([P(1), P(2), P(3)]) as ChainReceipt[];
  const expected = computeReceiptHash(chain[2]) as string;
  chain[2].payload.energy_j = 9.25;
  const v = verifyChain(chain, expected);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "HASH_MISMATCH");
});

test("CH3: seq gap refused", () => {
  const chain = buildChain([P(1), P(2), P(3)]) as ChainReceipt[];
  chain[2].seq = 5;
  const v = verifyChain(chain);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "SEQ_MISMATCH");
});

test("CH4: broken genesis link refused", () => {
  const chain = buildChain([P(1), P(2)]) as ChainReceipt[];
  chain[0].prevHash = "b".repeat(64);
  const v = verifyChain(chain);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "LINK_MISMATCH");
});

test("CH5: unsafe numeric in a receipt payload refused before hashing", () => {
  const v = verifyChain([{ seq: 1, prevHash: GENESIS_HASH, payload: { loss: 0.30000000000000004 } }]);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "UNSAFE_NUMERIC");
});

test("CH5b: reserved payload key refused", () => {
  const v = verifyChain([{ seq: 1, prevHash: GENESIS_HASH, payload: { seq: 2 } }]);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "RESERVED_KEY");
});

test("CH6: empty chain refused fail-closed", () => {
  const v = verifyChain([]);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "EMPTY_CHAIN");
});

test("CH8: service refuses construction on a tampered chain, no listener exists", () => {
  const keys = createEphemeralHarnessKeys();
  const chain = buildChain([P(1), P(2)]) as ChainReceipt[];
  chain[0].payload.action = "tampered";
  assert.throws(() => createAuthorityService({ sign: keys.sign, verify: keys.verify, chain }), /REFUSED_INVALID_CHAIN/);
});

test("CH9: service denies admit on head mismatch against the verified chain", async () => {
  const keys = createEphemeralHarnessKeys();
  const chain = buildChain([P(1), P(2), P(3)]) as ChainReceipt[];
  const head = computeReceiptHash(chain[2]) as string;
  void head;
  const svc = createAuthorityService({ sign: keys.sign, verify: keys.verify, chain });
  const run = await svc.start();
  try {
    const other = "c".repeat(64);
    const resp = await petitionAdmit(validRequest(other, "ch9"), { host: "127.0.0.1", port: run.port, timeoutMs: 3000 });
    assert.deepEqual(resp, { status: "denied", reason: "LEDGER_MISMATCH" });
    assert.equal(svc.admitCount(), 0);
  } finally {
    await run.stop();
  }
});

test("CH10 anchor: matching head admits; no-chain config keeps LAP97 behavior", async () => {
  const keys = createEphemeralHarnessKeys();
  const chain = buildChain([P(1), P(2), P(3)]) as ChainReceipt[];
  const head = computeReceiptHash(chain[2]) as string;
  const svc = createAuthorityService({ sign: keys.sign, verify: keys.verify, chain });
  const run = await svc.start();
  try {
    const resp = await petitionAdmit(validRequest(head, "ch10"), { host: "127.0.0.1", port: run.port, timeoutMs: 3000 });
    assert.equal(resp.status, "admitted");
    assert.equal(svc.admitCount(), 1);
  } finally {
    await run.stop();
  }
  // back-compat anchor: with no chain configured the LAP97 behavior is unchanged
  const svc2 = createAuthorityService({ sign: keys.sign, verify: keys.verify });
  const run2 = await svc2.start();
  try {
    const resp2 = await petitionAdmit(validRequest("d".repeat(64), "ch10b"), { host: "127.0.0.1", port: run2.port, timeoutMs: 3000 });
    assert.equal(resp2.status, "admitted");
  } finally {
    await run2.stop();
  }
});
