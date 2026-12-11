# Immune lattice TS runtime contract: offline skeleton (LAP 93)

Status: OFFLINE SKELETON ONLY. Kimi LAP93 ruling (nonce LAP93-DORECS-20261207-72d50c6d,
echo EXACT, sha16 f2c55f8caa1e2a24): no box writes, no network, no persistence, no
service start, no runtime-integration claim. Source contract: l90_immune_ts_contract.md
(LAP 90, design-only), sha256 7313880526c155e859824bb7d727c1d77d5de9cffaea04a94de5c6f58dc33f5f.

## What is here

- src/authority.ts: contract 2 request/response types, request validation, token
  mint/verify with INJECTED integrity hooks (skeleton carries no keys), head coupling
  (contract 3), scope coverage (contract 2).
- src/ledger.ts: head verification (contract 3), canonical encoder with unsafe-numeric
  refusal (contract 5 F6, contract 7 stringified numerics), append gating (contract 5 F3).
- src/readiness.ts: contract 4 readiness mapping and readyz computation, including the
  honest current state READ_ONLY with blocker ACTION_AUTHORITY_UNAVAILABLE.
- src/petitioner.ts: contract 2 fail-closed transport classification and the pure
  admit adjudication covering F1, F2, F3, F4, F5 and SCOPE_EXCEEDED.
- src/nonce.ts: boot-scoped nonce freshness and replay bookkeeping (contract 6 T7).
- test/authority.test.ts: the full battery below, deterministic (injected signer, clock, randomness).

## Test to contract clause map

| Test | Contract clause |
|---|---|
| T1 admit happy path, readyz 200 | 6 T1 (with 2, 3, 4) |
| T1b malformed inputs | 2 request shape |
| F1 runtime absent, blocker unchanged | 5 F1 |
| F2 ledger head mismatch, no split-brain | 5 F2 (with 3) |
| F3 expiry mid-window, receipt not appended | 5 F3 |
| F4 nonce replay | 5 F4 |
| F5 tampered token treated as F1 | 5 F5 |
| F6 canonical encoder rejects unsafe numerics | 5 F6 (with 7) |
| SCOPE FIRE on READ_ONLY token | 2 SCOPE_EXCEEDED |
| T7 restart: no admitted-state persistence | 6 T7 |
| MALFORMED_TOKEN garbage -> F1 class | 5 F5 equivalence |

T8 (full suite green) is split: this skeleton suite runs green here; the 121+ python
kernel tests remain on the box and are NOT claimed run this lap (box gate below).

## Deliberately NOT implemented (gated)

Loopback HTTP service, real signature keys, receipt-chain walk (GENESIS..head), the
python kernel petitioner transport, persistence of any kind, GPU/szl-router/Nemotron
integration, deployment. None of this skeleton grants authority at runtime; production
authority still requires the gated TS runtime per contract section 8.
