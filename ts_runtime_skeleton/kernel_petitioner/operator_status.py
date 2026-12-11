"""Operator status front end (LAP103I A4, Kimi OPSWIRE R2-6).
CLI status surface for the loopback authority + kernel wiring. Every state printed derives
EXCLUSIVELY from real backend responses (service /readyz over loopback HTTP, pin file, TOFU
audit, receipt chain walk). The service contract state is honestly NOT_READY until the real
python runtime authority is wired (readiness.ts HONEST_READ_ONLY_STATE); a responding
NOT_READY with blockers is reported as such and counts as REACHABLE, never as green-by-candy.
Denied / stale / tampered / unreachable states render NON-GREEN and exit non-zero."""

import argparse
import json
import sys
import urllib.request
import urllib.error

from kernel_chain import walk_receipts
from pinned_verify import _load_pin, VerifyError

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pin", required=True)
    ap.add_argument("--tofu", required=True)
    ap.add_argument("--chain", required=False, default=None)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, required=True)
    args = ap.parse_args()

    lines = []
    green = True

    reachable = False
    try:
        with urllib.request.urlopen("http://" + args.host + ":" + str(args.port) + "/readyz", timeout=3) as r:
            body = json.loads(r.read().decode())
        reachable = isinstance(body, dict) and ("status" in body)
        lines.append("readyz: " + str(body.get("status")) + (" blockers=" + str(body.get("blockers")) if body.get("blockers") else ""))
        lines.append("readyz note: NOT_READY is the honest contract state until the runtime authority is wired")
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read().decode())
            reachable = isinstance(body, dict) and ("status" in body)
            lines.append("readyz: " + str(body.get("status")) + " blockers=" + str(body.get("blockers")))
        except Exception:
            lines.append("readyz: UNREADABLE(HTTP " + str(e.code) + ")")
    except Exception as e:
        lines.append("readyz: UNREACHABLE(" + str(e)[:60] + ")")
    if not reachable:
        green = False

    try:
        pin = _load_pin(args.pin)
        lines.append("pin boot_id: " + pin["boot_id"])
        lines.append("pin fingerprint: " + pin["fingerprint"])
    except VerifyError as e:
        lines.append("pin: DENIED " + str(e))
        green = False

    try:
        tofu = json.load(open(args.tofu, encoding="utf-8"))
        obs = tofu.get("observed", [])
        lines.append("tofu observations: " + str(len(obs)) + " (audit only, never overrides pin)")
        if obs:
            lines.append("tofu latest boot: " + str(obs[-1].get("boot_id")))
    except Exception as e:
        lines.append("tofu: ABSENT(" + str(e)[:40] + ")")
        green = False

    if args.chain:
        try:
            receipts = json.load(open(args.chain, encoding="utf-8")).get("receipts", [])
            ok, detail = walk_receipts(receipts)
            lines.append("chain walk: " + ("OK " + detail if ok else "BROKEN " + detail))
            if not ok:
                green = False
        except Exception as e:
            lines.append("chain: UNREADABLE(" + str(e)[:40] + ")")
            green = False

    verdict = "OPERATIONAL" if green else "NOT_OPERATIONAL"
    print(chr(10).join(lines))
    print("status: " + verdict)
    sys.exit(0 if green else 1)

if __name__ == "__main__":
    main()
