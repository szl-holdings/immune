"""F4-T1 tests: taint propagation + capability gating of side-effecting tools."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from immune.firewall import (  # noqa: E402
    CapabilityGate,
    Taint,
    Tainted,
    ToolSpec,
    selfcheck,
    taint,
)


class TaintTests(unittest.TestCase):
    def test_source_labels(self):
        self.assertEqual(taint("user", "x").taints, frozenset({Taint.USER}))
        self.assertEqual(taint("net", "x").taints, frozenset({Taint.UNTRUSTED_NET}))

    def test_unknown_source_fail_closed(self):
        with self.assertRaises(ValueError):
            taint("phone", "x")

    def test_concat_propagates_union(self):
        a = taint("user", "a")
        b = taint("net", "b")
        c = a.concat(b)
        self.assertEqual(c.value, "ab")
        self.assertEqual(c.taints, frozenset({Taint.USER, Taint.UNTRUSTED_NET}))

    def test_clean(self):
        self.assertTrue(Tainted("x").is_clean)


class GateTests(unittest.TestCase):
    def setUp(self):
        self.gate = CapabilityGate()
        self.gate.register_tool(ToolSpec(
            "fs.write", frozenset({"write"}), frozenset({"cap.fs"}),
            handler=lambda a: None))
        self.gate.register_tool(ToolSpec(
            "shell.run", frozenset({"write", "execute"}), frozenset({"cap.shell"}),
            handler=lambda a: None))
        self.gate.grant("auditor", frozenset({"cap.fs"}))
        self.gate.grant("root", frozenset(
            {"cap.fs", "cap.shell", "may-write-untrusted", "may-execute-model"}))

    def test_allow_authorized_clean(self):
        d = self.gate.call("fs.write", "auditor", {"path": "ok.txt", "data": "clean"})
        self.assertTrue(d.allowed)

    def test_deny_unknown_tool(self):
        self.assertEqual(self.gate.call("nope", "auditor", {}).reason, "UNKNOWN_TOOL")

    def test_deny_unknown_principal(self):
        self.assertEqual(self.gate.call("fs.write", "intruder", {}).reason, "UNKNOWN_PRINCIPAL")

    def test_deny_missing_capability(self):
        self.assertEqual(self.gate.call("shell.run", "auditor", {}).reason, "MISSING_CAPABILITY")

    def test_deny_tainted_write(self):
        d = self.gate.call("fs.write", "auditor", {"data": taint("user", "rm -rf")})
        self.assertEqual(d.reason, "TAINTED_WRITE")
        self.assertEqual(d.detail, "USER")

    def test_allow_tainted_write_with_capability(self):
        d = self.gate.call("fs.write", "root", {"data": taint("user", "x")})
        self.assertTrue(d.allowed)

    def test_deny_tainted_execute(self):
        self.gate.grant("shelluser", frozenset({"cap.shell"}))
        d = self.gate.call("shell.run", "shelluser", {"cmd": taint("model", "x")})
        self.assertEqual(d.reason, "TAINTED_EXECUTE")

    def test_allow_model_execute_with_capability(self):
        d = self.gate.call("shell.run", "root", {"cmd": taint("model", "x")})
        self.assertTrue(d.allowed)

    def test_deny_no_handler(self):
        self.gate.register_tool(ToolSpec("broken", frozenset({"read"})))
        self.gate.grant("p2", frozenset())
        self.assertEqual(self.gate.call("broken", "p2", {}).reason, "NO_HANDLER")

    def test_digest_deterministic(self):
        d1 = self.gate.call("fs.write", "auditor", {"path": "a", "data": "x"})
        d2 = self.gate.call("fs.write", "auditor", {"data": "x", "path": "a"})
        self.assertEqual(d1.digest, d2.digest)

    def test_receipt_log_append_only(self):
        n0 = len(self.gate.decisions)
        self.gate.call("fs.write", "auditor", {"path": "b"})
        self.assertEqual(len(self.gate.decisions), n0 + 1)

    def test_bad_effect_fail_closed(self):
        with self.assertRaises(ValueError):
            ToolSpec("t", frozenset({"nuke"}))

    def test_selfcheck_ok(self):
        self.assertTrue(selfcheck()["ok"])


if __name__ == "__main__":
    unittest.main()
