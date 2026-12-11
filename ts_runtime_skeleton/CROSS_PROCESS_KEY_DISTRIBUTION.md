# Cross-process key distribution: design notes (LAP98 A4)

Status: DESIGN DOC ONLY per Kimi ruling LAP98-GREENLIGHT-20261209-9c41b7 (A4
design-doc only). No code, no contract change, no key material in this file.
Nothing here authorizes implementation; any build needs a fresh delta ruling.

## Problem

The authority service mints tokens signed by an injected Signer (OPT2 primary,
LAP97-DELTA2-20261209-81c3f7). A petitioner in another process or language must
verify the tag to close F1-class tampering. The test harness
(test/harness_keys.ts, OPT1) holds an ephemeral Ed25519 keypair in the node
process only and exposes no public key to other processes, so the python kernel
petitioner (LAP98 A2) currently verifies token structure only. The LAP98 A3
integration receipt records this as STRUCTURAL_ONLY_GATED_ON_A4_DESIGN.

## Constraints (LAP90 contract sha256 73138805 plus rulings)

- The service carries no key material; signer and verifier are injected (OPT2).
- The test-only key source stays behind the test gate (OPT1).
- Loopback only, no persistence, boot-scoped replay bookkeeping (contract 6 T7).
- Any change to the injected-hook contract needs a fresh Kimi delta ruling.

## Options

O1. Loopback key route. The authority service would expose a loopback-only route
publishing the verify public key at boot; a petitioner pins it per boot.
Pros: no deploy configuration. Cons: this is a CONTRACT CHANGE (a new route and
a new trust rule, trust-on-first-use over loopback) and has a TOFU race: a
compromised co-located process could answer the first fetch. Not recommended.

O2. Pre-shared public key pin at deploy. Deployment configuration gives the
petitioner the authority public key out of band; first use is recorded as a
TOFU receipt (fingerprint logged before first verify). The service keeps the
OPT2 injection unchanged; the key travels through deploy config, not through
the service. Pros: no service change, fits fail-closed deploy gating.
Cons: rotation needs a deploy step; the pinning procedure must be owner-gated.

O3. Persistent asymmetric keys. A persistent keypair for the authority,
replacing boot-scoped keys. STAYS GATED pending production key management
(storage, rotation, revocation). No work this lap and none implied here.

O4. Restart invalidation via boot-id (current harness behavior). Tags embed a
random boot identifier; tokens from a previous boot never verify. This remains
useful under O2: a pinned public key can ship with a boot-id so restart
invalidation semantics survive the move to pinned keys.

## Recommendation

O2 with O4 semantics: pre-shared pinned public key delivered out of band at
deploy, TOFU receipt recorded, boot-id restart invalidation retained. O1 is
rejected (contract change plus TOFU race). O3 stays gated. Implementation
requires a fresh delta ruling and a new contract section before any code.

## Honest gaps

- No pin channel is verified to exist; this is design only.
- The A3 integration verified structure, replay, expiry, scope, and ledger-head
  coupling against the real TS service; cross-process signature verification
  stays unimplemented until this design is ruled and built.
