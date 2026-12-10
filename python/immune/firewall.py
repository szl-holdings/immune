# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 SZL Holdings
"""F4-T1: taint-and-capability firewall for side-effecting tool calls.

Additive module (zero-stomp): imports nothing from the existing immune
runtime and modifies nothing. This is the reference enforcement surface;
wiring it into the runtime's dispatch is a separate, receipted step.

Honesty notes (estate doctrine):
- Reference implementation only; no end-to-end protection claim until wired
  and adversarially tested against the live runtime.
- Fail-closed: unknown tool, unknown principal, missing capability, risky
  taint, and missing handler are all DENY with a machine-readable reason.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from enum import Flag, auto
from typing import Any, Callable, Dict, FrozenSet, List, Mapping, Optional

FIREWALL_VERSION = "immune/firewall/v1"


class Taint(Flag):
    CLEAN = 0
    USER = auto()
    MODEL = auto()
    UNTRUSTED_NET = auto()
    VERIFIED_FILE = auto()


SOURCE_TAINTS: Dict[str, Taint] = {
    "user": Taint.USER,
    "model": Taint.MODEL,
    "net": Taint.UNTRUSTED_NET,
    "verified-file": Taint.VERIFIED_FILE,
}

KNOWN_EFFECTS = frozenset({"read", "write", "execute"})
RISKY_WRITE_TAINTS = frozenset({Taint.USER, Taint.UNTRUSTED_NET})


def canonical_json(obj: Any) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


@dataclass(frozen=True)
class Tainted:
    """A value carrying a taint set; concatenation propagates the union."""

    value: Any
    taints: FrozenSet[Taint] = frozenset()

    def concat(self, other: "Tainted") -> "Tainted":
        return Tainted(str(self.value) + str(other.value), self.taints | other.taints)

    @property
    def is_clean(self) -> bool:
        return not self.taints


def taint(source: str, value: Any) -> Tainted:
    try:
        flag = SOURCE_TAINTS[source]
    except KeyError:
        raise ValueError("unknown taint source: %r" % (source,)) from None
    return Tainted(value, frozenset({flag}))


@dataclass(frozen=True)
class ToolSpec:
    name: str
    effects: FrozenSet[str]
    required_capabilities: FrozenSet[str] = frozenset()
    handler: Optional[Callable[[Mapping[str, Any]], Any]] = None

    def __post_init__(self) -> None:
        if not self.name:
            raise ValueError("tool name must be non-empty")
        bad = set(self.effects) - KNOWN_EFFECTS
        if bad:
            raise ValueError("unknown effects: %s" % sorted(bad))


@dataclass(frozen=True)
class Decision:
    decision: str  # "ALLOW" | "DENY"
    reason: str
    tool: Optional[str]
    principal: Optional[str]
    digest: Optional[str]
    detail: str = ""

    @property
    def allowed(self) -> bool:
        return self.decision == "ALLOW"


class CapabilityGate:
    """Registry of tools and principals; every call yields an append-only receipt."""

    def __init__(self) -> None:
        self._tools: Dict[str, ToolSpec] = {}
        self._principals: Dict[str, FrozenSet[str]] = {}
        self.decisions: List[Decision] = []

    def register_tool(self, spec: ToolSpec) -> None:
        self._tools[spec.name] = spec

    def grant(self, principal: str, capabilities: FrozenSet[str]) -> None:
        if not principal:
            raise ValueError("principal must be non-empty")
        self._principals[principal] = frozenset(capabilities)

    def revoke(self, principal: str) -> None:
        self._principals.pop(principal, None)

    def capabilities_of(self, principal: str) -> FrozenSet[str]:
        return self._principals.get(principal, frozenset())

    @staticmethod
    def _arg_taints(args: Mapping[str, Any]) -> FrozenSet[Taint]:
        out = set()
        for value in args.values():
            if isinstance(value, Tainted):
                out |= set(value.taints)
        return frozenset(out)

    def _receipt(self, decision: Decision) -> Decision:
        self.decisions.append(decision)
        return decision

    def _digest(self, tool: str, principal: str, args: Mapping[str, Any]) -> str:
        plain = {
            "args": {k: (v.value if isinstance(v, Tainted) else v) for k, v in args.items()},
            "principal": principal,
            "tool": tool,
        }
        return hashlib.sha256(canonical_json(plain)).hexdigest()

    def call(self, tool: str, principal: str, args: Mapping[str, Any]) -> Decision:
        if not isinstance(args, Mapping):
            return self._receipt(Decision("DENY", "BAD_ARGS", tool, principal, None))
        digest = self._digest(tool, principal, args)
        spec = self._tools.get(tool)
        if spec is None:
            return self._receipt(Decision("DENY", "UNKNOWN_TOOL", tool, principal, digest))
        caps = self._principals.get(principal)
        if caps is None:
            return self._receipt(Decision("DENY", "UNKNOWN_PRINCIPAL", tool, principal, digest))
        missing = spec.required_capabilities - caps
        if missing:
            return self._receipt(Decision(
                "DENY", "MISSING_CAPABILITY", tool, principal, digest,
                detail=",".join(sorted(missing))))
        taints = self._arg_taints(args)
        if "write" in spec.effects:
            risky = taints & RISKY_WRITE_TAINTS
            if risky and "may-write-untrusted" not in caps:
                return self._receipt(Decision(
                    "DENY", "TAINTED_WRITE", tool, principal, digest,
                    detail=",".join(sorted(t.name for t in risky))))
        if "execute" in spec.effects and Taint.MODEL in taints:
            if "may-execute-model" not in caps:
                return self._receipt(Decision("DENY", "TAINTED_EXECUTE", tool, principal, digest))
        if spec.handler is None:
            return self._receipt(Decision("DENY", "NO_HANDLER", tool, principal, digest))
        spec.handler(args)
        return self._receipt(Decision("ALLOW", "ok", tool, principal, digest))


def selfcheck() -> Dict[str, Any]:
    gate = CapabilityGate()
    gate.register_tool(ToolSpec(
        "fs.write", frozenset({"write"}), frozenset({"cap.fs"}), handler=lambda a: None))
    gate.grant("audit", frozenset({"cap.fs"}))
    ok = gate.call("fs.write", "audit", {"path": "x"}).allowed
    denied = gate.call("fs.write", "audit", {"data": taint("user", "hi")}).decision == "DENY"
    if not ok or not denied:
        return {"ok": False, "module": FIREWALL_VERSION}
    return {"ok": True, "module": FIREWALL_VERSION}
