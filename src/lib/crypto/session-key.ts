/**
 * Holds the unlocked ECDH private key for the current tab, in memory. Set on
 * signup/login/unlock (after unwrapping), cleared on logout. Key agreement and
 * messaging read it from here.
 *
 * This module does not persist anything, but the same unwrapped key is also
 * cached in IndexedDB (src/lib/crypto/idb.ts, "unlocked" store) so a reload
 * does not ask for the passphrase again. That copy is a non-extractable
 * CryptoKey: scripts on this origin can use it, but cannot export it. It is
 * removed on logout.
 */

let unlockedPrivateKey: CryptoKey | null = null;

export function setUnlockedKey(key: CryptoKey): void {
  unlockedPrivateKey = key;
}

export function getUnlockedKey(): CryptoKey | null {
  return unlockedPrivateKey;
}

export function clearUnlockedKey(): void {
  unlockedPrivateKey = null;
}
