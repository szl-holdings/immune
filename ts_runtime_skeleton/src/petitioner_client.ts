// Kernel petitioner transport, LAP97 increment of the LAP90 TS runtime contract.
// The kernel NEVER holds action authority locally. Transport to the authority is
// loopback-only; every transport error, timeout, non-200, or parse failure is a
// fail-closed ACTION_AUTHORITY_UNAVAILABLE denial (contract 2). OPT2: the verify
// hook is injected by the caller; this module carries no keys and no fallback.

import { request as httpRequest } from "node:http";
import { type AdmitRequest, type AdmitResponse, type ActionClass, type Verifier } from "./authority.ts";
import { adjudicateAdmit, transportDenied, type PetitionerOutcome } from "./petitioner.ts";
import { assertLoopbackHost } from "./service.ts";

export interface AuthorityEndpoint {
  host: string; // must be 127.0.0.1 or ::1
  port: number;
  timeoutMs: number;
}

// Loopback enforcement on the client side: refuses BEFORE any socket is opened.
export function assertLoopbackEndpoint(host: string): void {
  assertLoopbackHost(host); // same rule as the service bind
}

export function petitionAdmit(req: AdmitRequest, ep: AuthorityEndpoint): Promise<AdmitResponse> {
  try {
    assertLoopbackEndpoint(ep.host);
  } catch (e) {
    return Promise.reject(e);
  }
  return new Promise<AdmitResponse>((resolve) => {
    let settled = false;
    const done = (r: AdmitResponse) => { if (!settled) { settled = true; resolve(r); } };
    const payload = JSON.stringify(req);
    const r = httpRequest(
      {
        host: ep.host,
        port: ep.port,
        path: "/admit",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
        },
        timeout: ep.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          if (res.statusCode !== 200) { done(transportDenied()); return; }
          try {
            done(JSON.parse(Buffer.concat(chunks).toString("utf8")) as AdmitResponse);
          } catch {
            done(transportDenied());
          }
        });
      },
    );
    r.on("timeout", () => { r.destroy(); done(transportDenied()); });
    r.on("error", () => { done(transportDenied()); });
    r.end(payload);
  });
}

// Use an admitted token for an attempted action class; the pure adjudication core
// stays in petitioner.ts (no duplication). The verify hook is injected (OPT2).
export function useToken(
  token: string,
  attempted: ActionClass,
  ctx: { nowMs: number; localHeadHash: string; seenNonces: Set<string>; verify: Verifier },
): PetitionerOutcome {
  return adjudicateAdmit(token, attempted, ctx);
}
