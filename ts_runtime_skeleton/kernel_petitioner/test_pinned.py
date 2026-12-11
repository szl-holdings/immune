"""LAP103I A4 pinned-verification integration battery (Kimi OPSWIRE R2-3/4/5/6, R4 gates).
Runs against the REAL TS loopback authority service spawned as a separate process with pinned
harness keys. Real Ed25519 cross-process verification, GPU router authorization, kernel receipt
chain walk, and operator status surface. Additive to test_petitioner.py (P1-P14 untouched).
NO GPU allocation happens anywhere in this battery; the router dispatches to a stub only."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SKELETON = os.path.dirname(HERE)
NODE = "/home/stephen/szl_sims/lane_immune88/scratch_l98/node-v24.19.0-linux-x64/bin/node"
DRIVER = os.path.join(SKELETON, "test", "pinned_service_driver.ts")
HEAD = "3f9adc00" + "a" * 56

from pinned_verify import verify_token, VerifyError
from gpu_router import GpuRouter, RouterDenial
from kernel_chain import KernelChain, walk_receipts
import petitioner

def gpu_apps():
    smi = shutil.which("nvidia-smi")
    if not smi:
        return "UNAVAILABLE"
    try:
        out = subprocess.run([smi, "--query-compute-apps=pid", "--format=csv,noheader"],
                             capture_output=True, text=True, timeout=10).stdout.strip()
        return out
    except Exception as e:
        return "ERROR:" + str(e)[:40]

class PinnedServiceTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.scratch = tempfile.mkdtemp(prefix="immune_lap103i_")
        cls.pin_path = os.path.join(cls.scratch, "authority_pin.json")
        cls.tofu_path = os.path.join(cls.scratch, "tofu.json")
        cls.stop_path = os.path.join(cls.scratch, "stop")
        cls.gpu_before = gpu_apps()
        cls.proc = subprocess.Popen(
            [NODE, DRIVER, cls.pin_path, cls.stop_path],
            cwd=SKELETON, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        cls.port = None
        cls.boot_id = None
        deadline = time.time() + 30
        while time.time() < deadline:
            line = cls.proc.stdout.readline()
            if line.startswith("PORT_READY"):
                parts = line.split()
                cls.port = int(parts[1])
                cls.boot_id = parts[3]
                break
            if cls.proc.poll() is not None:
                break
        if cls.port is None:
            raise RuntimeError("service driver did not start: rc=" + str(cls.proc.poll()))
        time.sleep(0.3)

    @classmethod
    def tearDownClass(cls):
        with open(cls.stop_path, "w") as f:
            f.write("stop")
        try:
            cls.proc.wait(timeout=15)
        except Exception:
            cls.proc.kill()
        gpu_after = gpu_apps()
        receipt = {"gpu_before": cls.gpu_before, "gpu_after": gpu_after,
                   "gpu_unchanged": cls.gpu_before == gpu_after,
                   "boot_id": cls.boot_id, "port": cls.port,
                   "note": "no GPU allocation anywhere in this battery; router target is a stub"}
        with open(os.path.join(HERE, "lap103i_gpu_receipt.json"), "w") as f:
            json.dump(receipt, f, indent=1)

    def admit(self, nonce, action_class="EVOLVE"):
        req = {"ledgerHeadHash": HEAD, "ledgerSeq": 1, "lane": "lane_immune88",
               "actionClass": action_class, "nonce": nonce, "wallClockMs": int(time.time() * 1000)}
        return petitioner.petition_admit(req, {"host": "127.0.0.1", "port": type(self).port})

    def test_P15_real_cross_process_admit_and_verify(self):
        resp = self.admit("lap103i-P15")
        self.assertEqual(resp["status"], "admitted")
        payload = verify_token(resp["token"], type(self).pin_path, type(self).tofu_path)
        self.assertEqual(payload["scope"], "EVOLVE")
        self.assertEqual(payload["boot_id"], type(self).boot_id)

    def test_P16_tampered_token_denied(self):
        resp = self.admit("lap103i-P16")
        self.assertEqual(resp["status"], "admitted")
        token = resp["token"]
        tampered = token[:token.rfind(".")] + "." + type(self).boot_id + "-" + "ab" * 64
        with self.assertRaises(VerifyError) as cm:
            verify_token(tampered, type(self).pin_path, type(self).tofu_path)
        self.assertIn("TAMPERED", str(cm.exception))

    def test_P17_stale_boot_denied(self):
        resp = self.admit("lap103i-P17")
        token = resp["token"]
        old_tag = token[token.rfind(".") + 1:]
        stale_tag = "ff" * 16 + old_tag[32:]
        stale = token[:token.rfind(".")] + "." + stale_tag
        with self.assertRaises(VerifyError) as cm:
            verify_token(stale, type(self).pin_path, type(self).tofu_path)
        self.assertIn("STALE_BOOT", str(cm.exception))

    def test_P18_mid_boot_pin_swap_denied(self):
        resp = self.admit("lap103i-P18a")
        self.assertEqual(resp["status"], "admitted")
        with open(type(self).pin_path) as f:
            pin = json.load(f)
        backup = dict(pin)
        fake_hex = "ab" * 44
        evil = dict(pin)
        evil["pubkey_spki_hex"] = fake_hex
        evil["fingerprint"] = hashlib.sha256(fake_hex.encode()).hexdigest()
        try:
            with open(type(self).pin_path, "w") as f:
                json.dump(evil, f)
            resp2 = self.admit("lap103i-P18b")
            with self.assertRaises(VerifyError) as cm:
                verify_token(resp2["token"], type(self).pin_path, type(self).tofu_path)
            self.assertIn("PIN_CHANGED_MID_BOOT", str(cm.exception))
        finally:
            with open(type(self).pin_path, "w") as f:
                json.dump(backup, f)

    def test_P19_gpu_router_authorization(self):
        router = GpuRouter(type(self).pin_path, type(self).tofu_path, type(self).boot_id)
        resp = self.admit("lap103i-P19")
        calls = []
        def target():
            calls.append(1)
            return "stub-ok"
        out = router.dispatch("EVOLVE", resp["token"], target)
        self.assertEqual(out["status"], "dispatched")
        self.assertEqual(len(calls), 1)
        with self.assertRaises(RouterDenial):
            router.dispatch("FIRE", resp["token"], target)
        tampered = resp["token"][:resp["token"].rfind(".")] + "." + type(self).boot_id + "-" + "cd" * 64
        with self.assertRaises(RouterDenial):
            router.dispatch("EVOLVE", tampered, target)
        self.assertEqual(len(calls), 1)
        ok, detail = router.chain.walk()
        self.assertTrue(ok, detail)

    def test_P20_chain_walk_negative_vectors(self):
        c = KernelChain()
        for i in range(5):
            c.append("event", {"i": i}, "boot-x")
        ok, _ = walk_receipts(c.receipts)
        self.assertTrue(ok)
        deleted = list(c.receipts)
        del deleted[2]
        ok, detail = walk_receipts(deleted)
        self.assertFalse(ok)
        reordered = list(c.receipts)
        reordered[1], reordered[2] = reordered[2], reordered[1]
        ok, detail = walk_receipts(reordered)
        self.assertFalse(ok)
        modified = json.loads(json.dumps(c.receipts))
        modified[3]["payload"] = {"i": 99}
        ok, detail = walk_receipts(modified)
        self.assertFalse(ok)

    def test_P21_operator_status_surface(self):
        chain_file = os.path.join(type(self).scratch, "chain.json")
        c = KernelChain()
        c.append("event", {"i": 1}, type(self).boot_id)
        with open(chain_file, "w") as f:
            json.dump({"receipts": c.receipts}, f)
        r = subprocess.run([sys.executable, os.path.join(HERE, "operator_status.py"),
                            "--pin", type(self).pin_path, "--tofu", type(self).tofu_path,
                            "--chain", chain_file, "--port", str(type(self).port)],
                           capture_output=True, text=True, timeout=20)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("OPERATIONAL", r.stdout)
        r2 = subprocess.run([sys.executable, os.path.join(HERE, "operator_status.py"),
                             "--pin", type(self).pin_path, "--tofu", type(self).tofu_path,
                             "--chain", chain_file, "--port", "1"],
                            capture_output=True, text=True, timeout=20)
        self.assertNotEqual(r2.returncode, 0)
        self.assertIn("NOT_OPERATIONAL", r2.stdout)

if __name__ == "__main__":
    unittest.main(verbosity=2)
