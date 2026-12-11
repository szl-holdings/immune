// Nonce helpers, per contract sections 2 and 6 T7.
// OFFLINE SKELETON: randomness is INJECTED so tests stay deterministic.

export type NonceSource = () => string;

export const DEFAULT_NONCE_SOURCE: NonceSource = () =>
  (crypto as unknown as { randomUUID(): string }).randomUUID().replace(/-/g, "");

// Contract 6 T7: admitted state must NOT survive restart; every boot mints fresh nonces.
// The seen-nonce set is boot-scoped by construction: a new boot gets a new empty set.
export function newBoot(): { seenNonces: Set<string>; freshNonce: NonceSource } {
  return { seenNonces: new Set<string>(), freshNonce: DEFAULT_NONCE_SOURCE };
}

export function isReplay(seen: ReadonlySet<string>, nonce: string): boolean {
  return seen.has(nonce);
}

export function recordNonce(seen: Set<string>, nonce: string): void {
  seen.add(nonce);
}
