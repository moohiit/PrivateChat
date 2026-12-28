import { importPeerPublicKey } from "./conversation";

/**
 * Checks that decide which public keys this device believes. Pure Web Crypto
 * and plain data: no network, no IndexedDB, so the same code runs in the
 * browser, on the /demo page and in scripts/crypto-check.ts.
 */

/**
 * Does `claimedPublicKeyBase64` belong to `privateKey`?
 *
 * The unlocked private key is non-extractable, so its public half cannot be
 * recomputed from it. Instead both are tested against a throwaway key pair:
 *
 *   ECDH(privateKey, ephemeralPublic) == ECDH(ephemeralPrivate, claimedPublic)
 *
 * The left side is d·E and the right side is e·Q, with E = e·G. They are equal
 * exactly when Q = d·G, i.e. when the claimed key is the real public key.
 *
 * One precision: ECDH output is the x-coordinate only, so the mirror point −Q
 * also passes. That key belongs to nobody else (its private half is −d, which
 * only the same user can compute) and it produces the same shared secret with
 * every peer, so accepting it gives an attacker nothing.
 *
 * Used when an identity is restored from the server's key backup: the backup's
 * public key comes from the server and must not be trusted as "mine" until it
 * is shown to match the private key that was just unwrapped.
 */
export async function publicKeyMatchesPrivateKey(
  privateKey: CryptoKey,
  claimedPublicKeyBase64: string,
): Promise<boolean> {
  let claimed: CryptoKey;
  try {
    claimed = await importPeerPublicKey(claimedPublicKeyBase64);
  } catch {
    return false; // not a valid P-256 public key at all
  }

  const ephemeral = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  )) as CryptoKeyPair;

  const [mine, theirs] = await Promise.all([
    crypto.subtle.deriveBits(
      { name: "ECDH", public: ephemeral.publicKey },
      privateKey,
      256,
    ),
    crypto.subtle.deriveBits(
      { name: "ECDH", public: claimed },
      ephemeral.privateKey,
      256,
    ),
  ]);

  return equalBytes(new Uint8Array(mine), new Uint8Array(theirs));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/* --------------------- trust on first use (key pinning) ------------------ */

/**
 * What to do with the public key the server just returned for a peer.
 *  - "first-use": nothing is pinned yet. Pin this key and use it.
 *  - "match":     same as the pinned key. Use it.
 *  - "changed":   different from the pinned key. Do NOT derive with it; the
 *                 conversation is blocked until the user accepts the new key.
 */
export type PeerKeyDecision = "first-use" | "match" | "changed";

export function decidePeerKey(
  pinnedPublicKeyBase64: string | null | undefined,
  servedPublicKeyBase64: string,
): PeerKeyDecision {
  if (!pinnedPublicKeyBase64) return "first-use";
  return pinnedPublicKeyBase64 === servedPublicKeyBase64 ? "match" : "changed";
}

/** A pinned peer key, as kept in IndexedDB (one per owner account + peer). */
export type PeerKeyPin = {
  peerUserId: string;
  publicKeyBase64: string;
  /** When this device first saw a key for the peer. */
  firstSeenAt: number;
  /** When the current key was pinned (first use, or the user accepting a change). */
  pinnedAt: number;
  /** How many times the user accepted a changed key for this peer. */
  changes: number;
};

/** The pin to store when a key is seen for the first time. */
export function firstUsePin(
  peerUserId: string,
  publicKeyBase64: string,
  now: number,
): PeerKeyPin {
  return {
    peerUserId,
    publicKeyBase64,
    firstSeenAt: now,
    pinnedAt: now,
    changes: 0,
  };
}

/** The pin to store when the user accepts a changed key. */
export function acceptedChangePin(
  previous: PeerKeyPin,
  newPublicKeyBase64: string,
  now: number,
): PeerKeyPin {
  return {
    ...previous,
    publicKeyBase64: newPublicKeyBase64,
    pinnedAt: now,
    changes: previous.changes + 1,
  };
}
