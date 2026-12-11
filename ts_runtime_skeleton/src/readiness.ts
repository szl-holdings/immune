// Readiness mapping, per contract section 4.
// OFFLINE SKELETON: pure computation over explicit state. No server, no /readyz route here.

export interface AuthorityState {
  authorityReady: boolean;
  blockers: string[]; // e.g. ACTION_AUTHORITY_UNAVAILABLE, EXPIRED_TOKEN, LEDGER_MISMATCH
}

export interface RuntimeState {
  runtimeReady: boolean; // already honest, python channel
  readReady: boolean;    // ledger non-empty, seq 1 verified, tamper test negative
  authority: AuthorityState;
}

// Current honest state per the contract: READ_ONLY, blocker ACTION_AUTHORITY_UNAVAILABLE.
export const HONEST_READ_ONLY_STATE: RuntimeState = {
  runtimeReady: true,
  readReady: true,
  authority: { authorityReady: false, blockers: ["ACTION_AUTHORITY_UNAVAILABLE"] },
};

export type Readyz =
  | { code: 200; status: "READY" }
  | { code: 503; status: "NOT_READY"; blockers: string[] };

// Contract 4: readyz is 200 READY only when read_ready AND authority_ready.
// The write_ready term is folded into authority (READ_ONLY write-through needs authority).
export function computeReadyz(state: RuntimeState): Readyz {
  if (state.runtimeReady && state.readReady && state.authority.authorityReady) {
    return { code: 200, status: "READY" };
  }
  const blockers: string[] = [];
  if (!state.runtimeReady) blockers.push("RUNTIME_NOT_READY");
  if (!state.readReady) blockers.push("READ_NOT_READY");
  for (const b of state.authority.blockers) blockers.push(b);
  if (!state.authority.authorityReady && blockers.length === 0) blockers.push("AUTHORITY_NOT_READY");
  return { code: 503, status: "NOT_READY", blockers };
}
