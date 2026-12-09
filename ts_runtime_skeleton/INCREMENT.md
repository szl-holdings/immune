# LAP97 increment: loopback authority service, kernel petitioner, negative battery

Status: SECOND INCREMENT of the LAP90 TS runtime contract (contract doc sha256
7313880526c155e859824bb7d727c1d77d5de9cffaea04a94de5c6f58dc33f5f). Base: commit
5d635a3 (LAP95 skeleton). Rulings: Kimi LAP97-EXECUTE-20261209-3af7c2 PARTIAL-GO
candidate A only; Kimi LAP97-DELTA2-20261209-81c3f7 OPT1+OPT2-GO.

The LAP95 skeleton README lists the loopback HTTP service and the kernel petitioner
transport as gated. This increment implements exactly those two plus the negative
battery, per the rulings above. Every other gated item below stays gated.

## What is new

- src/service.ts: loopback-only authority service. Binds 127.0.0.1 or ::1 ONLY;
  constructing with any other host throws before a listener exists. Routes are
  exactly POST /admit and GET /readyz. OPT2 is primary: signer and verifier are
  INJECTED hooks, the service carries no key material. Boot-scoped replay set
  (contract 6 T7), body-size cap with 413 refusal, malformed input refused at 400
  with the fail-closed denial class, unknown routes 404. No persistence, no logging
  of request or token contents.
- src/petitioner_client.ts: kernel petitioner transport. Loopback-only endpoint
  enforcement BEFORE any socket opens; every transport error, timeout, non-200, or
  parse failure maps to fail-closed ACTION_AUTHORITY_UNAVAILABLE (contract 2);
  token-use adjudication reuses the pure core in src/petitioner.ts.
- test/harness_keys.ts: TEST-ONLY ephemeral boot-scoped Ed25519 key source (the
  OPT1 delta). Memory only, never persisted or logged; a random boot identifier is
  embedded in every tag and checked on verify, so tokens never survive restart.
  Behind the test gate; production key management stays GATED.
- test/negative.test.ts: negative battery. Every named test demonstrates refusal
  or containment (N1..N12), plus one live happy-path anchor (T-LIVE).
- package.json: test script now runs both batteries; description updated honestly.

## Deliberately still GATED

Push, deployment, any exposure beyond loopback, persistent or production key
management, cross-process key distribution, receipt-chain walk (GENESIS..head),
python kernel integration, GPU and szl-router integration. This increment grants
NO production trust claim: authority readiness is true only while the loopback
service is running, and admitted state does not survive restart.

## Honesty notes

- The service clock (Date.now()) is authoritative for token expiry; the request
  wallClockMs field is validated for shape but not trusted for expiry.
- OPT2 primary means production wiring of sign and verify remains an injected-hook
  contract; nothing in src/ owns key material.
- The LAP95 skeleton files are byte-identical to commit 5d635a3; this increment
  only adds the files above and modifies package.json.
