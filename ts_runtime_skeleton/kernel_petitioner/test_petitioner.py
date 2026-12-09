"Python negative battery for the kernel petitioner transport (LAP98 A2)."
"Mirrors the TS negative battery: every named test demonstrates refusal or containment."
"Deterministic: hmac test-only key, local ephemeral fake authority on 127.0.0.1."

import base64
import hashlib
import hmac
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import petitioner

KEY = b"test-only-injected-key"
HEAD = "3f9adc00" + "a" * 56
OTHER_HEAD = "b" * 64


def sign(payload_json):
    return hmac.new(KEY, payload_json.encode("utf-8"), hashlib.sha256).hexdigest()


def verify(payload_json, tag):
    return hmac.compare_digest(sign(payload_json), tag)


def mint(scope, head, expires_at_ms, nonce):
    payload_json = json.dumps([scope, head, expires_at_ms, nonce], separators=(",", ":"))
    b64 = base64.b64encode(payload_json.encode("utf-8")).decode("ascii")
    return b64 + "." + sign(payload_json)


def valid_request(nonce, action_class="READ_ONLY"):
    return {"ledgerHeadHash": HEAD, "ledgerSeq": 1, "lane": "lane_immune88",
            "actionClass": action_class, "nonce": nonce, "wallClockMs": 1000}


class FakeAuthority(BaseHTTPRequestHandler):
    """Configurable fake authority: mode set per test via class attribute."""
    mode = "healthy"
    mint_nonce_reply = None

    def log_message(self, *args):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/admit":
            self._send(404, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
            return
        length = int(self.headers.get("content-length", "0"))
        raw = self.rfile.read(length)
        if self.mode == "notfound":
            self._send(404, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
            return
        if self.mode == "servererror":
            self._send(500, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
            return
        if self.mode == "garbage":
            body = b"not-json{"
            self.send_response(200)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.mode == "hang":
            time.sleep(3.0)
            self._send(200, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
            return
        try:
            req = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send(400, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
            return
        v = petitioner.validate_admit_request(req)
        if v is None:
            self._send(400, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
            return
        if FakeAuthority.seen_nonces is not None and v["nonce"] in FakeAuthority.seen_nonces:
            FakeAuthority.replays += 1
            self._send(200, {"status": "denied", "reason": "NONCE_REPLAY"})
            return
        if FakeAuthority.seen_nonces is not None:
            FakeAuthority.seen_nonces.add(v["nonce"])
        token = mint(v["actionClass"], v["ledgerHeadHash"], 10 ** 13, v["nonce"])
        self._send(200, {"status": "admitted", "token": token,
                         "payload": {"scope": v["actionClass"], "ledgerHeadHash": v["ledgerHeadHash"],
                                     "expiresAtMs": 10 ** 13, "nonce": v["nonce"]}})

    seen_nonces = None
    replays = 0


def start_fake(mode):
    FakeAuthority.mode = mode
    FakeAuthority.seen_nonces = set() if mode == "replay" else None
    FakeAuthority.replays = 0
    srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeAuthority)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


class TestNegativeBattery(unittest.TestCase):

    def test_P1_endpoint_refusal(self):
        for host in ("0.0.0.0", "10.1.2.3", "::", "authority.evil.example"):
            with self.assertRaises(ValueError):
                petitioner.assert_loopback(host)
        with self.assertRaises(ValueError):
            petitioner.petition_admit(valid_request("p1"), {"host": "10.1.2.3", "port": 1, "timeout_ms": 500})

    def test_P2_transport_fail_closed(self):
        resp = petitioner.petition_admit(valid_request("p2"), {"host": "127.0.0.1", "port": 1, "timeout_ms": 1500})
        self.assertEqual(resp, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})

    def test_P3_non_200_fail_closed(self):
        for mode in ("notfound", "servererror"):
            srv, port = start_fake(mode)
            try:
                resp = petitioner.petition_admit(valid_request("p3-" + mode), {"host": "127.0.0.1", "port": port, "timeout_ms": 2000})
                self.assertEqual(resp, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
            finally:
                srv.shutdown()
                srv.server_close()

    def test_P4_garbage_body_fail_closed(self):
        srv, port = start_fake("garbage")
        try:
            resp = petitioner.petition_admit(valid_request("p4"), {"host": "127.0.0.1", "port": port, "timeout_ms": 2000})
            self.assertEqual(resp, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
        finally:
            srv.shutdown()
            srv.server_close()

    def test_P5_timeout_fail_closed(self):
        srv, port = start_fake("hang")
        try:
            resp = petitioner.petition_admit(valid_request("p5"), {"host": "127.0.0.1", "port": port, "timeout_ms": 300})
            self.assertEqual(resp, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
        finally:
            srv.shutdown()
            srv.server_close()

    def test_P6_happy_path_and_adjudication(self):
        srv, port = start_fake("healthy")
        try:
            ep = {"host": "127.0.0.1", "port": port, "timeout_ms": 3000}
            resp = petitioner.petition_admit(valid_request("p6"), ep)
            self.assertEqual(resp["status"], "admitted")
            r, append, blockers = petitioner.adjudicate(resp["token"], "READ_ONLY",
                                                        {"now_ms": 5000, "local_head": HEAD,
                                                         "seen_nonces": set(), "verify": verify})
            self.assertEqual(r["status"], "admitted")
            self.assertTrue(append)
            self.assertEqual(blockers, [])
        finally:
            srv.shutdown()
            srv.server_close()

    def test_P7_replay_denied(self):
        srv, port = start_fake("replay")
        try:
            ep = {"host": "127.0.0.1", "port": port, "timeout_ms": 3000}
            first = petitioner.petition_admit(valid_request("p7"), ep)
            self.assertEqual(first["status"], "admitted")
            second = petitioner.petition_admit(valid_request("p7"), ep)
            self.assertEqual(second, {"status": "denied", "reason": "NONCE_REPLAY"})
            self.assertEqual(FakeAuthority.replays, 1)
            r, append, blockers = petitioner.adjudicate(first["token"], "READ_ONLY",
                                                        {"now_ms": 5000, "local_head": HEAD,
                                                         "seen_nonces": {"p7"}, "verify": verify})
            self.assertEqual(r, {"status": "denied", "reason": "NONCE_REPLAY"})
            self.assertFalse(append)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_P8_expiry_no_append(self):
        token = mint("READ_ONLY", HEAD, 4000, "p8")
        r, append, blockers = petitioner.adjudicate(token, "READ_ONLY",
                                                    {"now_ms": 4000, "local_head": HEAD,
                                                     "seen_nonces": set(), "verify": verify})
        self.assertEqual(r["status"], "denied")
        self.assertFalse(append)
        self.assertIn("EXPIRED_TOKEN", blockers)

    def test_P9_tampered_token_F1_class(self):
        token = mint("READ_ONLY", HEAD, 10 ** 13, "p9")
        tampered = token[:-2] + "zz"
        r, append, blockers = petitioner.adjudicate(tampered, "READ_ONLY",
                                                     {"now_ms": 5000, "local_head": HEAD,
                                                      "seen_nonces": set(), "verify": verify})
        self.assertEqual(r, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})
        self.assertFalse(append)

    def test_P10_malformed_token_F1_class(self):
        for bad in ("not-a-token", "", None, 42):
            r, append, blockers = petitioner.adjudicate(bad, "READ_ONLY",
                                                         {"now_ms": 5000, "local_head": HEAD,
                                                          "seen_nonces": set(), "verify": verify})
            self.assertEqual(r, {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"})

    def test_P11_scope_containment(self):
        token = mint("READ_ONLY", HEAD, 10 ** 13, "p11")
        r, append, blockers = petitioner.adjudicate(token, "FIRE",
                                                    {"now_ms": 5000, "local_head": HEAD,
                                                     "seen_nonces": set(), "verify": verify})
        self.assertEqual(r, {"status": "denied", "reason": "SCOPE_EXCEEDED"})
        self.assertFalse(append)

    def test_P12_heads_mismatch_no_split_brain(self):
        token = mint("READ_ONLY", OTHER_HEAD, 10 ** 13, "p12")
        r, append, blockers = petitioner.adjudicate(token, "READ_ONLY",
                                                    {"now_ms": 5000, "local_head": HEAD,
                                                     "seen_nonces": set(), "verify": verify})
        self.assertEqual(r, {"status": "denied", "reason": "LEDGER_MISMATCH"})
        self.assertFalse(append)

    def test_P13_request_validation_refusals(self):
        bads = [None, "s", 42, [], {},
                {**valid_request("x"), "ledgerHeadHash": "XYZ"},
                {**valid_request("x"), "ledgerSeq": 0},
                {**valid_request("x"), "ledgerSeq": 1.5},
                {**valid_request("x"), "lane": "lane_other"},
                {**valid_request("x"), "actionClass": "DELETE"},
                {**valid_request("x"), "nonce": ""},
                {**valid_request("x"), "nonce": "has space"},
                {**valid_request("x"), "wallClockMs": -1},
                {**valid_request("x"), "wallClockMs": 1.5}]
        for b in bads:
            self.assertIsNone(petitioner.validate_admit_request(b), json.dumps(b)[:60])
        with self.assertRaises(ValueError):
            petitioner.petition_admit({"bad": 1}, {"host": "127.0.0.1", "port": 1, "timeout_ms": 500})

    def test_P14_readyz_fail_closed_and_ready(self):
        srv, port = start_fake("healthy")
        try:
            ep = {"host": "127.0.0.1", "port": port, "timeout_ms": 2000}
            self.assertEqual(petitioner.readyz(ep)["status"], "NOT_READY")
            down = petitioner.readyz({"host": "127.0.0.1", "port": 1, "timeout_ms": 1500})
            self.assertEqual(down["status"], "NOT_READY")
            self.assertIn("ACTION_AUTHORITY_UNAVAILABLE", down["blockers"])
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
