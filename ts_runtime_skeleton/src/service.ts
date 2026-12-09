// Loopback-only runtime authority service, LAP97 increment of the LAP90 TS runtime
// contract (contract doc sha256 7313880526c155e859824bb7d727c1d77d5de9cffaea04a94de5c6f58dc33f5f).
// Rulings: Kimi LAP97-EXECUTE-20261209-3af7c2 PARTIAL-GO candidate A; Kimi
// LAP97-DELTA2-20261209-81c3f7 OPT1+OPT2-GO: injected signer/verifier hooks are the
// primary contract (OPT2), this service carries NO key material; the test-only
// ephemeral key source lives in test/harness_keys.ts behind the test gate (OPT1).
// Constraints honored: binds 127.0.0.1 or ::1 ONLY; no persistence; no logging of
// request or token contents; routes limited to POST /admit and GET /readyz;
// boot-scoped replay bookkeeping (contract 6 T7); no push, no exposure beyond loopback.

import { createServer, type Server } from "node:http";
import {
  type AdmitRequest, type AdmitResponse, type Signer, type Verifier,
  validateAdmitRequest, encodeAuthorityToken, type AuthorityTokenPayload,
} from "./authority.ts";
import { computeReadyz, type RuntimeState } from "./readiness.ts";
import { verifyChain, type ChainReceipt } from "./ledger.ts";

export const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "::1"];

// Loopback enforcement: the service refuses construction for any non-loopback host.
export function assertLoopbackHost(host: string): void {
  if (!LOOPBACK_HOSTS.includes(host)) {
    throw new Error("REFUSED_NON_LOOPBACK_BIND: " + host);
  }
}

export interface ServiceConfig {
  host: string;          // must be 127.0.0.1 or ::1
  port: number;          // 0 = ephemeral
  tokenWindowMs: number; // token lifetime minted by the authority
  maxBodyBytes: number;  // request body cap; larger bodies are refused
  sign: Signer;          // INJECTED per OPT2 primary contract; no keys here
  verify: Verifier;      // INJECTED per OPT2 primary contract
  chain?: readonly ChainReceipt[]; // optional verified receipt chain (LAP98, contract 3)
}

export interface RunningAuthority {
  host: string;
  port: number;
  stop(): Promise<void>;
}

export interface AuthorityService {
  start(): Promise<RunningAuthority>;
  admitCount(): number;
  denyCount(): number;
  replayCount(): number;
  config: Readonly<ServiceConfig>;
}

export function createAuthorityService(cfgIn: Partial<ServiceConfig>): AuthorityService {
  const cfg: ServiceConfig = {
    host: cfgIn.host ?? "127.0.0.1",
    port: cfgIn.port ?? 0,
    tokenWindowMs: cfgIn.tokenWindowMs ?? 5000,
    maxBodyBytes: cfgIn.maxBodyBytes ?? 65536,
    sign: cfgIn.sign as Signer,
    verify: cfgIn.verify as Verifier,
    chain: cfgIn.chain,
  };
  assertLoopbackHost(cfg.host);
  if (typeof cfg.sign !== "function" || typeof cfg.verify !== "function") {
    throw new Error("REFUSED_NO_INJECTED_HOOKS: signer and verifier are required (OPT2 primary)");
  }
  if (!Number.isSafeInteger(cfg.tokenWindowMs) || cfg.tokenWindowMs < 1) {
    throw new Error("REFUSED_BAD_WINDOW");
  }
  let pinnedHead: string | null = null;
  if (cfg.chain !== undefined) {
    const chainCheck = verifyChain(cfg.chain);
    if (!chainCheck.ok) {
      throw new Error("REFUSED_INVALID_CHAIN: " + chainCheck.reason + " " + chainCheck.detail);
    }
    pinnedHead = chainCheck.headHash;
  }
  const seenRequestNonces = new Set<string>(); // boot-scoped (contract 6 T7)
  let admitted = 0;
  let denied = 0;
  let replays = 0;
  let server: Server | null = null;

  const state: RuntimeState = {
    runtimeReady: true,
    readReady: true,
    authority: { authorityReady: false, blockers: ["ACTION_AUTHORITY_UNAVAILABLE"] },
  };

  function admit(req: AdmitRequest): AdmitResponse {
    if (pinnedHead !== null && req.ledgerHeadHash !== pinnedHead) {
      denied += 1;
      return { status: "denied", reason: "LEDGER_MISMATCH" };
    }
    if (seenRequestNonces.has(req.nonce)) {
      replays += 1;
      denied += 1;
      return { status: "denied", reason: "NONCE_REPLAY" };
    }
    seenRequestNonces.add(req.nonce);
    const payload: AuthorityTokenPayload = {
      scope: req.actionClass,
      ledgerHeadHash: req.ledgerHeadHash,
      expiresAtMs: Date.now() + cfg.tokenWindowMs, // service clock is authoritative
      nonce: req.nonce,
    };
    const token = encodeAuthorityToken(payload, cfg.sign);
    admitted += 1;
    return { status: "admitted", token, payload };
  }

  const srv: Server = createServer((req, res) => {
    const send = (code: number, body: unknown) => {
      const text = JSON.stringify(body);
      res.writeHead(code, {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(text)),
      });
      res.end(text);
    };
    if (req.method === "GET" && req.url === "/readyz") {
      const readyz = computeReadyz(state);
      send(readyz.code, readyz);
      return;
    }
    if (req.method === "POST" && req.url === "/admit") {
      let size = 0;
      let refused = false;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        if (refused) return;
        size += c.length;
        if (size > cfg.maxBodyBytes) {
          refused = true;
          denied += 1;
          send(413, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        if (refused) return;
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          denied += 1;
          send(400, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
          return;
        }
        const v = validateAdmitRequest(parsed);
        if (!v.ok) {
          denied += 1;
          send(400, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
          return;
        }
        send(200, admit(v.value));
      });
      return;
    }
    denied += 1;
    send(404, { status: "denied", reason: "ACTION_AUTHORITY_UNAVAILABLE" });
  });

  return {
    config: cfg,
    admitCount: () => admitted,
    denyCount: () => denied,
    replayCount: () => replays,
    start: () =>
      new Promise<RunningAuthority>((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(cfg.port, cfg.host, () => {
          const addr = srv.address();
          const port = typeof addr === "object" && addr !== null ? addr.port : cfg.port;
          server = srv;
          // The authority is available exactly while this loopback listener is up.
          state.authority = { authorityReady: true, blockers: [] };
          resolve({ host: cfg.host, port, stop: () => new Promise<void>((r) => srv.close(() => r())) });
        });
      }),
  };
}
