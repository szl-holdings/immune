"""Pinned cross-process token verification (LAP103I A4, Kimi OPSWIRE R2-2/R2-3).
Python mirror of test/pinned_authority.ts: loads the pinned public key file published by the
TS authority service boot, and verifies admit tokens with REAL Ed25519 signatures via the
cryptography library. TOFU: first observation per boot is recorded for audit; it can NEVER
override the pin. A pin fingerprint change inside the same boot_id is a mid-boot pin swap and
fails closed. Private key material is never present on this side. Fail-closed everywhere."""

import base64
import hashlib
import json
import os
import time

try:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.hazmat.primitives.serialization import load_der_public_key
    _CRYPTO = True
except Exception:
    _CRYPTO = False

GENESIS = "0" * 64

class VerifyError(Exception):
    """Denial reason carrier; never raises green on error paths."""

def _load_pin(pin_path):
    if not os.path.isfile(pin_path):
        raise VerifyError("PIN_MISSING")
    try:
        with open(pin_path, encoding="utf-8") as f:
            pin = json.load(f)
    except Exception:
        raise VerifyError("PIN_MALFORMED")
    if pin.get("version") != 1 or pin.get("algo") != "ed25519":
        raise VerifyError("PIN_MALFORMED")
    for k in ("boot_id", "pubkey_spki_hex", "fingerprint"):
        if not isinstance(pin.get(k), str) or not pin[k]:
            raise VerifyError("PIN_MALFORMED")
    if _fp(pin["pubkey_spki_hex"]) != pin["fingerprint"]:
        raise VerifyError("PIN_INTEGRITY")
    return pin

def _fp(spki_hex):
    return hashlib.sha256(spki_hex.encode("utf-8")).hexdigest()

def _tofu_record(tofu_path, pin):
    """Audit-only first-observation record per boot. Never overrides the pin."""
    rec = {"observed": []}
    if os.path.isfile(tofu_path):
        try:
            with open(tofu_path, encoding="utf-8") as f:
                rec = json.load(f)
        except Exception:
            rec = {"observed": []}
    seen = rec.get("observed", [])
    for entry in seen:
        if entry.get("boot_id") == pin["boot_id"]:
            if entry.get("fingerprint") != pin["fingerprint"]:
                raise VerifyError("PIN_CHANGED_MID_BOOT")
            return rec
    seen.append({"boot_id": pin["boot_id"], "fingerprint": pin["fingerprint"],
                 "first_seen_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    rec["observed"] = seen
    d = os.path.dirname(tofu_path) or "."
    os.makedirs(d, exist_ok=True)
    with open(tofu_path, "w", encoding="utf-8") as f:
        json.dump(rec, f, indent=1)
    return rec

def verify_token(token, pin_path, tofu_path):
    """Verify an admit token against the pinned public key.
    Returns payload dict on success; raises VerifyError with the denial reason."""
    if not _CRYPTO:
        raise VerifyError("NO_CRYPTO_LIB")
    if not isinstance(token, str) or "." not in token:
        raise VerifyError("MALFORMED_TOKEN")
    b64, tag = token[:token.rfind(".")], token[token.rfind(".") + 1:]
    try:
        payload_json = base64.b64decode(b64).decode("utf-8")
    except Exception:
        raise VerifyError("MALFORMED_TOKEN")
    if "-" not in tag:
        raise VerifyError("MALFORMED_TOKEN")
    tag_boot, sig_hex = tag[:tag.index("-")], tag[tag.index("-") + 1:]
    pin = _load_pin(pin_path)
    _tofu_record(tofu_path, pin)
    if tag_boot != pin["boot_id"]:
        raise VerifyError("STALE_BOOT")
    try:
        pub = load_der_public_key(bytes.fromhex(pin["pubkey_spki_hex"]))
        if not isinstance(pub, Ed25519PublicKey):
            raise VerifyError("PIN_MALFORMED")
        pub.verify(bytes.fromhex(sig_hex), payload_json.encode("utf-8"))
    except VerifyError:
        raise
    except Exception:
        raise VerifyError("TAMPERED_TOKEN")
    try:
        scope, head, expires_ms, nonce = json.loads(payload_json)
    except Exception:
        raise VerifyError("MALFORMED_TOKEN")
    if scope not in ("READ_ONLY", "EVOLVE", "FIRE"):
        raise VerifyError("MALFORMED_TOKEN")
    return {"scope": scope, "ledgerHeadHash": head, "expiresAtMs": expires_ms, "nonce": nonce,
            "boot_id": pin["boot_id"], "fingerprint": pin["fingerprint"]}
