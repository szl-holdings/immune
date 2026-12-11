// Negative battery, LAP97 increment. Per the Kimi LAP97 ruling condition, every
// named test demonstrates REFUSAL or CONTAINMENT, not happy path. N1..N12 are the
// negative battery; T-LIVE is the single live happy-path anchor proving the
// loopback service actually serves. Deterministic where possible; the harness key
// source is ephemeral per boot by design (restart invalidation is itself tested).

import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { createAuthorityService, assertLoopbackHost, type AuthorityService } from "../src/service.ts";
import { petitionAdmit, assertLoopbackEndpoint, useToken } from "../src/petitioner_client.ts";
import { createEphemeralHarnessKeys, type HarnessKeys } from "./harness_keys.ts";
import type { AdmitRequest } from "../src/authority.ts";

const HEAD = "3f9adc00" + "a".repeat(56);

function validRequest(
  nonce: string,
  actionClass: "READ_ONLY" | "EVOLVE" | "FIRE" = "READ_ONLY",
): AdmitRequest {
  return {
    ledgerHeadHash: HEAD,
    ledgerSeq: 1,
    lane: "lane_immune88",
    actionClass,
    nonce,
    wallClockMs: 1000,
  };
}

interface Run { svc: AuthorityService; port: number; keys: HarnessKeys; stop(): Promise<void> }

async function withService(cfg: Record<string, unknown>, fn: (r: Run) => Promise<void>): Promise<void> {
  const keys = createEphemeralHarnessKeys();
  const svc = createAuthorityService({ sign: keys.sign, verify: keys.verify, ...cfg });
  const run = await svc.start();
  try {
    await fn({ svc, port: run.port, keys, stop: run.stop });
  } finally {
    await run.stop();
  }
}

function rawPost(
  port: number,
  path: string,
  payload: string,
  maxWaitMs = 3000,
): Promise<{ code: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ code: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    r.on("error", reject);
    const timer = setTimeout(() => { r.destroy(); reject(new Error("rawPost timeout")); }, maxWaitMs);
    timer.unref();
    r.end(payload);
  });
}

function rawGet(port: number, path: string): Promise<{ code: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ code: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", reject);
    const timer = setTimeout(() => { r.destroy(); reject(new Error("rawGet timeout")); }, 3000);
    timer.unref();
    r.end();
  });
}

test("N1 bind refusal: service refuses non-loopback hosts at construction, no listener exists", () => {
  const keys = createEphemeralHarnessKeys();
  for (const host of ["0.0.0.0", "::", "192.168.1.5", "localhost.evil.tld", ""]) {
    assert.throws(() => createAuthorityService({ host, sign: keys.sign, verify: keys.verify }), /REFUSED_NON_LOOPBACK_BIND/);
  }
  assert.throws(() => assertLoopbackHost("0.0.0.0"), /REFUSED_NON_LOOPBACK_BIND/);
  assert.doesNotThrow(() => assertLoopbackHost("127.0.0.1"));
  assert.doesNotThrow(() => assertLoopbackHost("::1"));
});

test("N2 endpoint refusal: petitioner refuses non-loopback authority BEFORE any socket", () => {
  for (const host of ["0.0.0.0", "10.1.2.3", "::", "evil.example.com"]) {
    assert.throws(() => assertLoopbackEndpoint(host), /REFUSED_NON_LOOPBACK_BIND/);
  }
  assert.doesNotThrow(() => assertLoopbackEndpoint("127.0.0.1"));
  // the same refusal fires from inside petitionAdmit: no request is ever attempted
  assert.rejects(petitionAdmit(validRequest("n2"), { host: "10.1.2.3", port: 1, timeoutMs: 500 }), /REFUSED_NON_LOOPBACK_BIND/);
});

test("N3 malformed and oversize bodies: refused at the door, no token ever minted", async () => {
  await withService({ maxBodyBytes: 512 }, async (r) => {
    const malformedPayloads: string[] = [
      "not json at all",
      "null",
      "42",
      JSON.stringify([]),
      JSON.stringify({ bad: 1 }),
      JSON.stringify({ ...validRequest("n3"), lane: "lane_other" }),
      JSON.stringify({ ...validRequest("n3"), actionClass: "DELETE" }),
      JSON.stringify({ ...validRequest("n3"), ledgerSeq: 0 }),
    ];
    for (const p of malformedPayloads) {
      const res = await rawPost(r.port, "/admit", p);
      assert.equal(res.code, 400, p);
      assert.ok(res.body.includes("denied"));
      assert.ok(res.body.includes("ACTION_AUTHORITY_UNAVAILABLE"));
    }
    // oversize body: refused with 413, still no token
    const big = "x".repeat(1024);
    const over = await rawPost(r.port, "/admit", big);
    assert.equal(over.code, 413);
    assert.ok(over.body.includes("ACTION_AUTHORITY_UNAVAILABLE"));
    assert.equal(r.svc.admitCount(), 0);
    assert.ok(r.svc.denyCount() >= malformedPayloads.length);
  });
});

test("N4 replay through the real service: second identical petition denied NONCE_REPLAY", async () => {
  await withService({}, async (r) => {
    const ep = { host: "127.0.0.1", port: r.port, timeoutMs: 3000 };
    const first = await petitionAdmit(validRequest("replay-nonce-1"), ep);
    assert.equal(first.status, "admitted");
    const second = await petitionAdmit(validRequest("replay-nonce-1"), ep);
    assert.deepEqual(second, { status: "denied", reason: "NONCE_REPLAY" });
    assert.equal(r.svc.admitCount(), 1);
    assert.equal(r.svc.replayCount(), 1);
  });
});

test("N5 expiry: token past its window is refused, receipt NOT appended", async () => {
  await withService({ tokenWindowMs: 30 }, async (r) => {
    const ep = { host: "127.0.0.1", port: r.port, timeoutMs: 3000 };
    const res = await petitionAdmit(validRequest("expiry-nonce"), ep);
    assert.equal(res.status, "admitted");
    if (res.status !== "admitted") return;
    await sleep(90);
    const out = useToken(res.token, "READ_ONLY", {
      nowMs: Date.now(),
      localHeadHash: HEAD,
      seenNonces: new Set(),
      verify: r.keys.verify,
    });
    assert.equal(out.response.status, "denied");
    assert.equal(out.appendReceipt, false);
    assert.ok(out.blockers.includes("EXPIRED_TOKEN"));
  });
});

test("N6 tampered token: signature broken, treated as F1 class denial", async () => {
  await withService({}, async (r) => {
    const ep = { host: "127.0.0.1", port: r.port, timeoutMs: 3000 };
    const res = await petitionAdmit(validRequest("tamper-nonce"), ep);
    assert.equal(res.status, "admitted");
    if (res.status !== "admitted") return;
    const tampered = res.token.slice(0, -4) + "ffff";
    const out = useToken(tampered, "READ_ONLY", {
      nowMs: Date.now(),
      localHeadHash: HEAD,
      seenNonces: new Set(),
      verify: r.keys.verify,
    });
    assert.deepEqual(out.response, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
    assert.equal(out.appendReceipt, false);
  });
});

test("N7 unknown route: 404 with denial class, and petitioner maps non-200 to fail-closed", async () => {
  await withService({}, async (r) => {
    const res = await rawPost(r.port, "/evil", "{}");
    assert.equal(res.code, 404);
    assert.ok(res.body.includes("ACTION_AUTHORITY_UNAVAILABLE"));
    // a well-formed client petition against a malformed-request 400 maps to
    // transportDenied (contract 2 fail-closed), never to a local fallback grant
    const bad = await petitionAdmit({ ...validRequest("n7"), ledgerSeq: 0 } as AdmitRequest, {
      host: "127.0.0.1", port: r.port, timeoutMs: 3000,
    });
    assert.deepEqual(bad, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
    assert.equal(r.svc.admitCount(), 0);
  });
});

test("N8 fail-closed transport: authority unreachable -> denied, no local fallback", async () => {
  const res = await petitionAdmit(validRequest("n8"), { host: "127.0.0.1", port: 1, timeoutMs: 1500 });
  assert.deepEqual(res, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
});

test("N9 scope containment: READ_ONLY token cannot attempt FIRE", async () => {
  await withService({}, async (r) => {
    const ep = { host: "127.0.0.1", port: r.port, timeoutMs: 3000 };
    const res = await petitionAdmit(validRequest("scope-nonce"), ep);
    assert.equal(res.status, "admitted");
    if (res.status !== "admitted") return;
    const out = useToken(res.token, "FIRE", {
      nowMs: Date.now(),
      localHeadHash: HEAD,
      seenNonces: new Set(),
      verify: r.keys.verify,
    });
    assert.deepEqual(out.response, { status: "denied", reason: "SCOPE_EXCEEDED" });
    assert.equal(out.appendReceipt, false);
  });
});

test("N10 restart invalidation: a token from boot A never verifies at boot B", async () => {
  await withService({}, async (r) => {
    const ep = { host: "127.0.0.1", port: r.port, timeoutMs: 3000 };
    const res = await petitionAdmit(validRequest("restart-nonce"), ep);
    assert.equal(res.status, "admitted");
    if (res.status !== "admitted") return;
    const nextBoot = createEphemeralHarnessKeys();
    assert.notEqual(nextBoot.bootId, r.keys.bootId);
    assert.equal(nextBoot.verify("any-payload", "deadbeef.deadbeef"), false);
    const out = useToken(res.token, "READ_ONLY", {
      nowMs: Date.now(),
      localHeadHash: HEAD,
      seenNonces: new Set(),
      verify: nextBoot.verify, // new boot instance: old token must fail
    });
    assert.deepEqual(out.response, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
    assert.equal(out.appendReceipt, false);
  });
});

test("N11 no key leakage: harness and service objects carry no extractable key material", () => {
  const keys = createEphemeralHarnessKeys();
  const dumped = JSON.stringify(keys);
  assert.equal(dumped.includes("PRIVATE KEY"), false);
  assert.equal(dumped.includes("PUBLIC KEY"), false);
  assert.equal("privateKey" in keys, false);
  const svc = createAuthorityService({ sign: keys.sign, verify: keys.verify });
  const svcDump = JSON.stringify(svc.config);
  assert.equal(svcDump.includes("PRIVATE KEY"), false);
  assert.equal(svcDump.includes("seed"), false);
});

test("N12 containment after stop: once the authority stops, petitions fail closed", async () => {
  const keys = createEphemeralHarnessKeys();
  const svc = createAuthorityService({ sign: keys.sign, verify: keys.verify });
  const run = await svc.start();
  const port = run.port;
  await run.stop();
  const res = await petitionAdmit(validRequest("n12"), { host: "127.0.0.1", port, timeoutMs: 1500 });
  assert.deepEqual(res, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
});

test("T-LIVE anchor: one live happy path through the real loopback service", async () => {
  await withService({}, async (r) => {
    const ready = await rawGet(r.port, "/readyz");
    assert.equal(ready.code, 200);
    assert.ok(ready.body.includes("READY"));
    const ep = { host: "127.0.0.1", port: r.port, timeoutMs: 3000 };
    const res = await petitionAdmit(validRequest("live-nonce-1"), ep);
    assert.equal(res.status, "admitted");
    if (res.status !== "admitted") return;
    assert.equal(res.payload.scope, "READ_ONLY");
    assert.ok(res.payload.expiresAtMs > Date.now());
    const out = useToken(res.token, "READ_ONLY", {
      nowMs: Date.now(),
      localHeadHash: HEAD,
      seenNonces: new Set(),
      verify: r.keys.verify,
    });
    assert.equal(out.response.status, "admitted");
    assert.equal(out.appendReceipt, true);
    assert.deepEqual(out.blockers, []);
    assert.equal(r.svc.admitCount(), 1);
  });
});
