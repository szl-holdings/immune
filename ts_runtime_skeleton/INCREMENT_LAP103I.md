# LAP103I increment: pinned cross-process key verification (A4) + kernel/GPU-router wiring

Kimi adjudication nonce SZL-KIMI-LAP103I-OPSWIRE-7d31a9c4e2f8, ECHO_EXACT (receipt
lap103i_kimi_ruling.json). Owner directive: execute do all your recommendations desktop
commander and get it all operational and wired up front end and back end no gaps or bandaids.
Kimi R1: (a) YES on-box loopback-only completion of A4, kernel wiring, GPU router, receipt
chain; (b) NO push; (c) NO exposure beyond loopback; (d) NO persistent production keys;
(e) NO frontier fire. This increment is additive on top of HEAD 9c80df7 (LAP98 chain walk).

## What this adds

- test/pinned_authority.ts: A4 pinned-key channel for the test harness. The ephemeral
  boot-scoped Ed25519 keypair is generated in memory as before; the PUBLIC key is published
  through an independent pinned file (SPKI DER hex + sha256 fingerprint + boot_id) so a
  SEPARATE PROCESS can verify tokens cryptographically instead of structurally. Private key
  never leaves memory. Pin file is the harness trust anchor; TOFU is audit-only.
- test/pinned_service.test.ts: TS battery PIN-1..PIN-7 (pin well-formedness, cross-process
  verify via file round-trip, tamper, wrong-key, stale boot, pin integrity, full HTTP loop).
- test/pinned_service_driver.ts: stop-file-lifetime service driver for cross-language tests.
- kernel_petitioner/pinned_verify.py: python verifier with REAL Ed25519 via cryptography:
  STALE_BOOT, TAMPERED_TOKEN, PIN_MISSING, PIN_MALFORMED, PIN_INTEGRITY,
  PIN_CHANGED_MID_BOOT denials; TOFU first-observation records per boot (never override pin).
- kernel_petitioner/kernel_chain.py: append-only hash-linked kernel receipt chain with
  tamper/reorder/delete-detecting walk.
- kernel_petitioner/gpu_router.py: authorization path for protected GPU dispatch. Every
  protected route consults the verified authority decision BEFORE dispatch; non-allocating
  by construction (dispatch target is injected; this increment NEVER touches the GPU).
- kernel_petitioner/operator_status.py: operator status CLI. States derive exclusively from
  real backend responses (readyz loopback HTTP, pin, TOFU, chain walk); non-green and
  non-zero exit on denied/stale/tampered/unreachable. Note: /readyz NOT_READY is the
  documented honest contract state (readiness.ts) and is reported truthfully; reachability,
  not READY-ness, feeds the operational verdict.
- kernel_petitioner/test_pinned.py: integration battery P15..P21 against the REAL TS
  service process: cross-process admit+verify, tamper, stale boot, mid-boot pin swap, GPU
  router admit/deny, chain walk negative vectors, operator status green/non-green. Records
  before/after GPU compute-app sets (lap103i_gpu_receipt.json) proving zero GPU allocation.
- package.json: test list extended additively with test/pinned_service.test.ts.

## Explicitly NOT done (per Kimi R1 b/c/d/e)

No push, no deployment, no exposure beyond loopback, no persistent production keys,
no frontier training fire, no GPU allocation, no tenant/nedo/vLLM disturbance.

