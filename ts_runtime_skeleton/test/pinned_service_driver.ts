// Pinned service driver (LAP103I A4). Test-only: starts the loopback authority service with
// pinned harness keys, writes the pin file, prints PORT_READY <port>, and runs until the stop
// file appears (stop-file lifetime per contract). No keys persisted besides the public pin.
import { createPinnedHarnessKeys, writePin } from "./pinned_authority.ts";
import { createAuthorityService } from "../src/service.ts";
import * as fs from "node:fs";

const pinPath = process.argv[2];
const stopPath = process.argv[3];
if (!pinPath || !stopPath) { console.error("usage: node pinned_service_driver.ts <pinPath> <stopPath>"); process.exit(2); }
const h = createPinnedHarnessKeys();
writePin(h.pin, pinPath);
const svc = createAuthorityService({ host: "127.0.0.1", port: 0, sign: h.sign, verify: h.verify });
const run = await svc.start();
console.log("PORT_READY " + run.port + " BOOT " + h.bootId + " FP " + h.pin.fingerprint);
while (!fs.existsSync(stopPath)) {
  await new Promise((r) => setTimeout(r, 200));
}
await run.stop();
console.log("SERVICE_STOPPED");

