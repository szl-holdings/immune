"""GPU router authorization path (LAP103I A4, Kimi OPSWIRE R2-4).
Every protected dispatch route consults the verified authority decision BEFORE any dispatch.
Integration scope is NON-ALLOCATING: the router never touches the GPU itself; tests dispatch to
an injected stub target only. Invalid, stale, tampered, expired, or wrong-scope authorization
denies fail-closed and NEVER reaches the target. Decisions append to the kernel receipt chain."""

import time
from kernel_chain import KernelChain
from pinned_verify import verify_token, VerifyError

ACTION_ORDER = {"READ_ONLY": 0, "EVOLVE": 1, "FIRE": 2}

class RouterDenial(Exception):
    pass

class GpuRouter:
    def __init__(self, pin_path, tofu_path, boot_id):
        self.pin_path = pin_path
        self.tofu_path = tofu_path
        self.boot_id = boot_id
        self.chain = KernelChain()
        self.dispatched = 0
        self.denied = 0

    def dispatch(self, action_class, token, target, now_ms=None):
        """Authorize then dispatch. target is called ONLY on verified admit."""
        now_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        try:
            payload = verify_token(token, self.pin_path, self.tofu_path)
        except VerifyError as e:
            self.denied += 1
            self.chain.append("router_deny", {"action": action_class, "reason": str(e)}, self.boot_id)
            raise RouterDenial("DENIED_VERIFY:" + str(e))
        if ACTION_ORDER.get(payload["scope"], 99) < ACTION_ORDER.get(action_class, 99):
            self.denied += 1
            self.chain.append("router_deny", {"action": action_class, "reason": "SCOPE_EXCEEDED"}, self.boot_id)
            raise RouterDenial("DENIED_SCOPE_EXCEEDED")
        if payload["expiresAtMs"] < now_ms:
            self.denied += 1
            self.chain.append("router_deny", {"action": action_class, "reason": "TOKEN_EXPIRED"}, self.boot_id)
            raise RouterDenial("DENIED_EXPIRED")
        self.chain.append("router_admit", {"action": action_class, "scope": payload["scope"],
                          "nonce": payload["nonce"], "head": payload["ledgerHeadHash"]}, self.boot_id)
        result = target()  # non-allocating stub in tests; NEVER a GPU call in this increment
        self.dispatched += 1
        self.chain.append("router_dispatch", {"action": action_class, "result": str(result)[:64]}, self.boot_id)
        return {"status": "dispatched", "result": result, "boot_id": payload["boot_id"]}
