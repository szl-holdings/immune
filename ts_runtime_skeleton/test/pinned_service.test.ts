// Pinned-key layer battery (LAP103I A4, Kimi OPSWIRE R2-2). Cross-process REAL signature
// verification: tokens minted by the in-memory ephemeral key are verified against the PIN FILE
// public key, exactly as a separate petitioner process would. No mocks of the crypto. Additive;
// the LAP97/98 batteries stay untouched.

import test from "node:test";
import assert from "node:assert/strict";
import { createPinnedHarnessKeys, writePin, readPin, verifyWithPin, sha256Hex } from "./pinned_authority.ts";
import { encodeAuthorityToken } from "../src/authority.ts";
import { createAuthorityService } from "../src/service.ts";

const HEAD = "3f9adc00" + "a".repeat(56);

test("PIN-1 pin file is well-formed and fingerprint = sha256(spki_hex)", () => {
  const h = createPinnedHarnessKeys();
  assert.equal(h.pin.fingerprint, sha256Hex(h.pin.pubkey_spki_hex));
  assert.match(h.pin.boot_id, /^[0-9a-f]{32}$/);
  assert.equal(h.pin.algo, "ed25519");
});

test("PIN-2 cross-process verify: in-memory-signed token verifies against PIN pubkey from file", () => {
  const h = createPinnedHarnessKeys();
  const token = encodeAuthorityToken({ scope: "READ_ONLY", ledgerHeadHash: HEAD, expiresAtMs: 9999999999999, nonce: "n-2" }, h.sign);
  const [b64, tag] = token.split(".");
  const payloadJson = Buffer.from(b64, "base64").toString("utf8");
  writePin(h.pin, "/tmp/immune_pin_test/pin2.json");
  const pin2 = readPin("/tmp/immune_pin_test/pin2.json");
  assert.equal(verifyWithPin(payloadJson, tag, pin2), true);
});

test("PIN-3 tampered payload fails closed", () => {
  const h = createPinnedHarnessKeys();
  const token = encodeAuthorityToken({ scope: "EVOLVE", ledgerHeadHash: HEAD, expiresAtMs: 9999999999999, nonce: "n-3" }, h.sign);
  const [b64, tag] = token.split(".");
  const tamperedJson = JSON.stringify(["FIRE", HEAD, 9999999999999, "n-3"]);
  assert.equal(verifyWithPin(tamperedJson, tag, h.pin), false);
});

test("PIN-4 wrong-key: token from a second boot never verifies against the first pin", () => {
  const h1 = createPinnedHarnessKeys();
  const h2 = createPinnedHarnessKeys();
  const token = encodeAuthorityToken({ scope: "READ_ONLY", ledgerHeadHash: HEAD, expiresAtMs: 9999999999999, nonce: "n-4" }, h2.sign);
  const [b64, tag] = token.split(".");
  const payloadJson = Buffer.from(b64, "base64").toString("utf8");
  assert.equal(verifyWithPin(payloadJson, tag, h1.pin), false);
  assert.equal(verifyWithPin(payloadJson, tag, h2.pin), true);
});

test("PIN-5 stale boot: token carrying foreign boot id vs current pin -> deny", () => {
  const h = createPinnedHarnessKeys();
  const token = encodeAuthorityToken({ scope: "READ_ONLY", ledgerHeadHash: HEAD, expiresAtMs: 9999999999999, nonce: "n-5" }, h.sign);
  const [b64, tag] = token.split(".");
  const sep = tag.indexOf("-");
  const staleTag = "ff".repeat(16) + tag.slice(sep);
  const payloadJson = Buffer.from(b64, "base64").toString("utf8");
  assert.equal(verifyWithPin(payloadJson, staleTag, h.pin), false);
});

test("PIN-6 pin integrity: fingerprint mismatch inside the pin -> deny", () => {
  const h = createPinnedHarnessKeys();
  const token = encodeAuthorityToken({ scope: "READ_ONLY", ledgerHeadHash: HEAD, expiresAtMs: 9999999999999, nonce: "n-6" }, h.sign);
  const [b64, tag] = token.split(".");
  const payloadJson = Buffer.from(b64, "base64").toString("utf8");
  const badPin = { ...h.pin, fingerprint: "0".repeat(64) };
  assert.equal(verifyWithPin(payloadJson, tag, badPin), false);
});

test("PIN-7 full service loop: HTTP admit token verifies against the pin file", async () => {
  const h = createPinnedHarnessKeys();
  writePin(h.pin, "/tmp/immune_pin_test/loop.json");
  const svc = createAuthorityService({ host: "127.0.0.1", port: 0, sign: h.sign, verify: h.verify });
  const run = await svc.start();
  try {
    const body = JSON.stringify({ ledgerHeadHash: HEAD, ledgerSeq: 1, lane: "lane_immune88", actionClass: "READ_ONLY", nonce: "n-7", wallClockMs: Date.now() });
    const res = await fetch("http://127.0.0.1:" + run.port + "/admit", { method: "POST", body });
    const j: any = await res.json();
    assert.equal(j.status, "admitted");
    const [b64, tag] = (j.token as string).split(".");
    const payloadJson = Buffer.from(b64, "base64").toString("utf8");
    const pin2 = readPin("/tmp/immune_pin_test/loop.json");
    assert.equal(verifyWithPin(payloadJson, tag, pin2), true);
  } finally {
    await run.stop();
  }
});

