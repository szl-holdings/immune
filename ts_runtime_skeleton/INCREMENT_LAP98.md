# LAP98 increment: receipt-chain walk (contract 3, GENESIS..head)

Third increment of the LAP90 TS runtime contract. Base: commit 48e61a4 (which sits
atop 0825e03, my LAP97 increment, plus a sibling seat lap98 python kernel
petitioner transport, its fix, and a doc-only cross-process key distribution
design; all sibling files untouched by this increment). Rulings: Kimi
LAP98-GREENLIGHT-20261209-9c4a02 A-then-B-GO; Kimi LAP98-DELTA-20261209-b3e75f
DELTA-GO (build on 48e61a4, pre-write abort gate, additive-only).

## What is new

- src/ledger.ts (additive): GENESIS_HASH convention (all-zero stand-in, real
  genesis pinned at the box gate, same disclosure as CANONICAL_SEQ1_HASH),
  ChainReceipt type, canonical receipt text with unsafe-numeric and reserved-key
  refusal, computeReceiptHash, buildChain helper, and verifyChain: the contract 3
  walk GENESIS..head with typed fail-closed reasons (EMPTY_CHAIN, LINK_MISMATCH,
  SEQ_MISMATCH, HASH_MISMATCH, UNSAFE_NUMERIC, RESERVED_KEY) and an optional
  expectedHeadHash that anchors the head so a tampered LAST receipt is caught.
- src/service.ts (additive): optional chain config verified at construction
  (invalid chain refuses boot, REFUSED_INVALID_CHAIN) and head coupling at admit
  (request head must equal the verified chain head, else LEDGER_MISMATCH, no
  token minted). No chain configured keeps the exact LAP97 behavior.
- test/chain.test.ts: the chain battery. CH2, CH2b, CH3, CH4, CH5, CH5b, CH6,
  CH8, CH9 demonstrate refusal or containment; CH1 and CH10 are the anchors,
  including a back-compat anchor proving LAP97 behavior is unchanged without a
  chain.
- package.json: test script runs all three batteries; description updated.

## Honesty notes

- The chain is an in-memory verified structure: no persistence, no writes, the
  service pins the head at boot and never re-walks a mutated chain.
- Internal tampering is caught by linkage; tampering the last receipt is caught
  only against a supplied or pinned expected head (that is what head coupling
  provides); this is disclosed, not hidden.
- Still gated: push, deployment, exposure beyond loopback, persistent production
  keys, cross-process key distribution (sibling design doc exists; code stays
  gated), python kernel integration beyond the sibling transport, GPU/router.
