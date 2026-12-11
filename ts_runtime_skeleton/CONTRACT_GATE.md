# CONTRACT_GATE (Kimi LAP93 Q1 scope): predicates required before ANY box write

Ruling: HOLD on ssh/box implementation until each predicate below is measured and
recorded. This lap made NO box writes and ran NO ssh commands toward the lane.

1. Contract version/hash: l90_immune_ts_contract.md sha256
   7313880526c155e859824bb7d727c1d77d5de9cffaea04a94de5c6f58dc33f5f. RECORDED.
2. Lane path/worktree identity: /home/stephen/szl_sims/lane_immune88 (immune HEAD 9fc43e5
   per contract; HEAD-claim itself to be re-measured at the box, not assumed). UNVERIFIED this lap.
3. Clean worktree status + baseline at the moment of write. UNVERIFIED this lap.
4. No sibling seat active in the lane at write time. UNVERIFIED this lap.
5. Permitted write roots (scratch subpath only, e.g. lane_immune88/ts_runtime/). UNVERIFIED this lap.
6. ssh target + read-only probe result (route: wsl ssh forever-home.tail0b9937.ts.net). NOT RUN this lap.
7. Reversible commit/checkpoint plan: single commit on the skeleton subpath, no history
   rewrites, receipts published with readback BEFORE any ledger line. PLANNED.

Missing predicates 2-6 mean the next lap starts with a read-only ssh probe + recording,
then the skeleton lands as one reversible commit. Fail-closed if any predicate fails.
