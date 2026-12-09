"""Kernel receipt chain (LAP103I A4, Kimi OPSWIRE R2-5). Append-only hash-linked chain for
kernel-side decision receipts (petitioner verifications, GPU router decisions, operator reads).
GENESIS convention mirrors src/ledger.ts (all-zero hash). walk() verifies contiguity, linkage,
and tamper; boot boundaries are preserved as historical receipts."""

import hashlib
import json

GENESIS = "0" * 64

def _canon(payload):
    return json.dumps({k: payload[k] for k in sorted(payload)}, separators=(",", ":"))

def make_receipt(seq, prev_hash, kind, payload, boot_id):
    body = {"seq": seq, "prev": prev_hash, "kind": kind, "payload": payload, "boot_id": boot_id}
    h = hashlib.sha256(_canon(body).encode("utf-8")).hexdigest()
    receipt = dict(body)
    receipt["hash"] = h
    return receipt

class KernelChain:
    def __init__(self):
        self.receipts = []

    def append(self, kind, payload, boot_id):
        prev = self.receipts[-1]["hash"] if self.receipts else GENESIS
        seq = len(self.receipts) + 1
        r = make_receipt(seq, prev, kind, payload, boot_id)
        self.receipts.append(r)
        return r

    def head(self):
        return self.receipts[-1]["hash"] if self.receipts else GENESIS

    def walk(self):
        """Verify full linkage. Returns (ok, detail)."""
        prev = GENESIS
        for i, r in enumerate(self.receipts):
            if r["seq"] != i + 1:
                return False, "GAP_OR_REORDER at seq " + str(r.get("seq"))
            if r["prev"] != prev:
                return False, "BROKEN_LINK at seq " + str(r["seq"])
            body = {k: r[k] for k in ("seq", "prev", "kind", "payload", "boot_id")}
            expect = hashlib.sha256(_canon(body).encode("utf-8")).hexdigest()
            if r["hash"] != expect:
                return False, "MODIFIED at seq " + str(r["seq"])
            prev = r["hash"]
        return True, "OK " + str(len(self.receipts)) + " receipts, head " + prev

def walk_receipts(receipts):
    """Stateless walk over a receipt list (for cross-process/serialized chains)."""
    c = KernelChain()
    c.receipts = list(receipts)
    return c.walk()
