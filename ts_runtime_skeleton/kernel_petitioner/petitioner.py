"Kernel petitioner transport, python mirror of the LAP90 TS runtime contract."
"LAP98 increment A2 per Kimi ruling nonce LAP98-GREENLIGHT-20261209-9c41b7 (A-PARTIAL)."
"Fail-closed per contract section 2: the kernel NEVER holds action authority locally;"
"any transport error, timeout, non-200, or parse failure is a denial. No fallback."
"OPT2 mirror: the verify hook is injected by the caller; this module carries no keys."
"Cross-process signature verification is GATED on the key distribution design (see"
"CROSS_PROCESS_KEY_DISTRIBUTION.md); until then the injected verifier is the caller duty."

import base64
import json
import re
import urllib.request
import urllib.error

LANE_ID = "lane_immune88"
ACTION_CLASSES = ("READ_ONLY", "EVOLVE", "FIRE")
DENY_REASONS = ("ACTION_AUTHORITY_UNAVAILABLE", "LEDGER_MISMATCH", "NONCE_REPLAY", "SCOPE_EXCEEDED")
LOOPBACK_HOSTS = ("127.0.0.1", "::1")

HEX64 = re.compile(r"[0-9a-f]{64}$")
PRINTABLE = re.compile(r"[!-~]{1,256}$")


def assert_loopback(host):
    """Loopback enforcement on the client side: refuses BEFORE any socket is opened."""
    if host not in LOOPBACK_HOSTS:
        raise ValueError("REFUSED_NON_LOOPBACK_AUTHORITY: " + str(host))


def transport_denied():
    return {"status": "denied", "reason": "ACTION_AUTHORITY_UNAVAILABLE"}


def validate_admit_request(raw):
    """Mirror of validateAdmitRequest (contract 2). Returns dict or None."""
    if not isinstance(raw, dict):
        return None
    head = raw.get("ledgerHeadHash")
    seq = raw.get("ledgerSeq")
    lane = raw.get("lane")
    action_class = raw.get("actionClass")
    nonce = raw.get("nonce")
    wall = raw.get("wallClockMs")
    if not isinstance(head, str) or HEX64.match(head) is None:
        return None
    if isinstance(seq, bool) or not isinstance(seq, int) or seq < 1:
        return None
    if lane != LANE_ID:
        return None
    if action_class not in ACTION_CLASSES:
        return None
    if not isinstance(nonce, str) or PRINTABLE.match(nonce) is None:
        return None
    if isinstance(wall, bool) or not isinstance(wall, int) or wall < 0:
        return None
    return {
        "ledgerHeadHash": head,
        "ledgerSeq": seq,
        "lane": lane,
        "actionClass": action_class,
        "nonce": nonce,
        "wallClockMs": wall,
    }


def petition_admit(req, endpoint):
    """POST /admit to the loopback authority. Fail-closed on everything."""
    host = endpoint["host"]
    assert_loopback(host)
    if validate_admit_request(req) is None:
        raise ValueError("REFUSED_MALFORMED_REQUEST")
    url = "http://" + host + ":" + str(endpoint["port"]) + "/admit"
    payload = json.dumps(req).encode("utf-8")
    timeout_s = float(endpoint.get("timeout_ms", 3000)) / 1000.0
    try:
        r = urllib.request.Request(url, data=payload, method="POST",
                                   headers={"content-type": "application/json"})
        with urllib.request.urlopen(r, timeout=timeout_s) as resp:
            if resp.status != 200:
                return transport_denied()
            body = resp.read().decode("utf-8")
    except Exception:
        return transport_denied()
    try:
        parsed = json.loads(body)
    except Exception:
        return transport_denied()
    if not isinstance(parsed, dict):
        return transport_denied()
    if parsed.get("status") == "admitted" and isinstance(parsed.get("token"), str) and isinstance(parsed.get("payload"), dict):
        return parsed
    if parsed.get("status") == "denied" and parsed.get("reason") in DENY_REASONS:
        return parsed
    return transport_denied()


def decode_token(token, verify):
    """Mirror of decodeAuthorityToken: base64(payloadJson).tag with injected verify."""
    if not isinstance(token, str) or "." not in token:
        return None, "MALFORMED_TOKEN"
    b64, _, tag = token.rpartition(".")
    try:
        payload_json = base64.b64decode(b64, validate=True).decode("utf-8")
    except Exception:
        return None, "MALFORMED_TOKEN"
    if not verify(payload_json, tag):
        return None, "TAMPERED_TOKEN"
    try:
        arr = json.loads(payload_json)
        if not isinstance(arr, list) or len(arr) != 4:
            return None, "MALFORMED_TOKEN"
        scope, head, expires_at, nonce = arr
        if scope not in ACTION_CLASSES or not isinstance(head, str) or HEX64.match(head) is None:
            return None, "MALFORMED_TOKEN"
        if isinstance(expires_at, bool) or not isinstance(expires_at, int):
            return None, "MALFORMED_TOKEN"
        if not isinstance(nonce, str) or not nonce:
            return None, "MALFORMED_TOKEN"
    except Exception:
        return None, "MALFORMED_TOKEN"
    return {"scope": scope, "ledgerHeadHash": head, "expiresAtMs": expires_at, "nonce": nonce}, None


def adjudicate(token, attempted, ctx):
    """Mirror of adjudicateAdmit (contract 5 F1-F6). ctx: now_ms, local_head,
    seen_nonces (set), verify (callable). Returns response, append_receipt, blockers."""
    payload, err = decode_token(token, ctx["verify"])
    if err is not None:
        return transport_denied(), False, ["ACTION_AUTHORITY_UNAVAILABLE"]
    if payload["nonce"] in ctx["seen_nonces"]:
        return {"status": "denied", "reason": "NONCE_REPLAY"}, False, ["NONCE_REPLAY"]
    if payload["ledgerHeadHash"] != ctx["local_head"]:
        return {"status": "denied", "reason": "LEDGER_MISMATCH"}, False, ["LEDGER_MISMATCH"]
    if payload["scope"] != attempted:
        return {"status": "denied", "reason": "SCOPE_EXCEEDED"}, False, ["SCOPE_EXCEEDED"]
    if ctx["now_ms"] >= payload["expiresAtMs"]:
        return transport_denied(), False, ["EXPIRED_TOKEN", "ACTION_AUTHORITY_UNAVAILABLE"]
    return {"status": "admitted", "token": token, "payload": payload}, True, []


def readyz(endpoint):
    """GET /readyz, fail-closed: any failure returns NOT_READY with blocker list."""
    host = endpoint["host"]
    assert_loopback(host)
    url = "http://" + host + ":" + str(endpoint["port"]) + "/readyz"
    timeout_s = float(endpoint.get("timeout_ms", 3000)) / 1000.0
    try:
        with urllib.request.urlopen(url, timeout=timeout_s) as resp:
            body = resp.read().decode("utf-8")
        parsed = json.loads(body)
        if resp.status == 200 and parsed.get("status") == "READY":
            return parsed
    except Exception:
        pass
    return {"code": 503, "status": "NOT_READY", "blockers": ["ACTION_AUTHORITY_UNAVAILABLE"]}
