"use client";

import {
  generateIdentityKeyPair,
  exportPublicKeyBase64,
  wrapPrivateKey,
  unwrapPrivateKey,
} from "@/lib/crypto/keys";
import {
  saveIdentity,
  loadIdentity,
  getWrappedKey,
  storeUnwrappedKey,
  loadUnwrappedKey,
  clearUnwrappedKeys,
  type StoredIdentity,
} from "@/lib/crypto/idb";
import {
  setUnlockedKey,
  clearUnlockedKey,
  getUnlockedKey,
} from "@/lib/crypto/session-key";
import { clearConversationKeys } from "@/lib/crypto/keystore";
import { bytesToBase64, base64ToBytes } from "@/lib/crypto/encoding";
import { publicKeyMatchesPrivateKey } from "@/lib/crypto/trust";

export type AuthResult = {
  userId: string;
  username: string;
};

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function errorMessage(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  return (data?.error as string) ?? `request failed (${res.status})`;
}

type ServerBackup = {
  wrapped: string;
  salt: string;
  iv: string;
  publicKey: string;
};

/**
 * Fetch the session user's key backup: the passphrase-wrapped private key the
 * server stores, plus the public key the server has on record for the account.
 */
async function fetchKeyBackup(): Promise<ServerBackup | null> {
  const res = await fetch("/api/auth/key-backup");
  if (!res.ok) return null;
  const { backup } = (await res.json()) as { backup: ServerBackup | null };
  return backup;
}

const MISMATCH_LOCAL =
  "The public key saved on this device does not belong to its private key, so the key was not unlocked. Clear this site's data and sign in again to restore from your backup.";
const MISMATCH_BACKUP =
  "Restore refused: the public key the server sent with your key backup does not match the private key inside it. Nothing was saved on this device.";
const BACKUP_UNWRAP_FAILED =
  "The encrypted key backup on the server could not be unlocked with this passphrase, so it was not restored.";
const LOCAL_UNWRAP_FAILED =
  "Wrong passphrase for the key saved on this device.";

/**
 * Unwrap a locally stored identity and confirm its public key really is the
 * public half of the private key. The public key is what the safety number is
 * computed from, so it has to be right.
 */
async function unlockLocalIdentity(
  identity: StoredIdentity,
  password: string,
): Promise<CryptoKey> {
  let privateKey: CryptoKey;
  try {
    privateKey = await unwrapPrivateKey(getWrappedKey(identity), password);
  } catch {
    throw new Error(LOCAL_UNWRAP_FAILED);
  }
  if (!(await publicKeyMatchesPrivateKey(privateKey, identity.publicKeyBase64))) {
    throw new Error(MISMATCH_LOCAL);
  }
  return privateKey;
}

/**
 * Restore the identity from the server's key backup (new device/browser).
 *
 * The backup's public key comes from the server, so it is not trusted as "my
 * public key" until it is proven to match the private key: the wrapped key is
 * unwrapped with the passphrase first, then publicKeyMatchesPrivateKey runs,
 * and only if that passes is anything written to IndexedDB. Returns null when
 * the server has no backup; throws when the backup cannot be used.
 */
async function restoreFromBackup(
  userId: string,
  username: string,
  password: string,
): Promise<{ identity: StoredIdentity; privateKey: CryptoKey } | null> {
  const backup = await fetchKeyBackup();
  if (!backup) return null;

  const wrapped = {
    wrapped: base64ToBytes(backup.wrapped),
    salt: base64ToBytes(backup.salt),
    iv: base64ToBytes(backup.iv),
  };

  let privateKey: CryptoKey;
  try {
    privateKey = await unwrapPrivateKey(wrapped, password);
  } catch {
    throw new Error(BACKUP_UNWRAP_FAILED);
  }
  if (!(await publicKeyMatchesPrivateKey(privateKey, backup.publicKey))) {
    throw new Error(MISMATCH_BACKUP);
  }

  await saveIdentity({
    userId,
    username,
    publicKeyBase64: backup.publicKey,
    ...wrapped,
  });
  const identity = await loadIdentity(userId);
  if (!identity) throw new Error("Could not save the restored key on this device.");
  return { identity, privateKey };
}

/**
 * Backfill the server backup from a local identity if the server has none yet
 * (for accounts created before key backup existed). Best-effort; never throws.
 */
async function backfillBackup(identity: StoredIdentity): Promise<void> {
  try {
    if (await fetchKeyBackup()) return;
    await postJson("/api/auth/key-backup", {
      wrapped: bytesToBase64(identity.wrapped),
      salt: bytesToBase64(identity.salt),
      iv: bytesToBase64(identity.iv),
    });
  } catch {
    /* best-effort */
  }
}

/**
 * Signup: generate the identity keypair in-browser, wrap the private key with
 * a key derived from the passphrase, store it locally AND upload the wrapped
 * blob as a backup so other devices can restore it.
 *
 * What leaves the browser: the username, the public key, the wrapped private
 * key and the passphrase itself (the server hashes it for login). The
 * unwrapped private key is never sent. Because the server receives the
 * passphrase in the same request as the wrapped key, it has to be trusted not
 * to keep the passphrase; see "Known limits" in SECURITY.md.
 */
export async function signup(
  username: string,
  password: string,
): Promise<AuthResult> {
  const keyPair = await generateIdentityKeyPair();
  const publicKeyBase64 = await exportPublicKeyBase64(keyPair.publicKey);
  const wrapped = await wrapPrivateKey(keyPair.privateKey, password);

  const res = await postJson("/api/auth/signup", {
    username,
    password,
    publicKey: publicKeyBase64,
    wrappedKey: {
      wrapped: bytesToBase64(wrapped.wrapped),
      salt: bytesToBase64(wrapped.salt),
      iv: bytesToBase64(wrapped.iv),
    },
  });
  if (!res.ok) throw new Error(await errorMessage(res));

  const { userId } = (await res.json()) as AuthResult;

  await saveIdentity({ userId, username, publicKeyBase64, ...wrapped });

  // Use the non-extractable unwrapped key everywhere (cache survives reloads).
  const privateKey = await unwrapPrivateKey(wrapped, password);
  setUnlockedKey(privateKey);
  await storeUnwrappedKey(userId, privateKey);
  return { userId, username };
}

/**
 * Login: authenticate (the passphrase is sent to the server, which checks it
 * against its Argon2id hash), then unlock the private key. If this device has
 * no local key (new device/browser), restore it from the server's encrypted
 * backup: unwrap with the passphrase, check the public key belongs to it, and
 * only then save it here.
 */
export async function login(
  username: string,
  password: string,
): Promise<AuthResult & { hasLocalKey: boolean }> {
  const res = await postJson("/api/auth/login", { username, password });
  if (!res.ok) throw new Error(await errorMessage(res));

  const { userId } = (await res.json()) as AuthResult;

  let identity = await loadIdentity(userId);
  let privateKey: CryptoKey;
  if (identity) {
    privateKey = await unlockLocalIdentity(identity, password);
  } else {
    const restored = await restoreFromBackup(userId, username, password);
    if (!restored) {
      return { userId, username, hasLocalKey: false };
    }
    ({ identity, privateKey } = restored);
  }

  setUnlockedKey(privateKey);
  await storeUnwrappedKey(userId, privateKey);
  await backfillBackup(identity);
  return { userId, username, hasLocalKey: true };
}

export type UnlockStatus = "ready" | "needs-passphrase" | "no-key";

/**
 * Ensure the private key is unlocked for this user without a fresh login.
 * Order: in-memory key -> IndexedDB unwrapped cache (survives reload) -> local
 * wrapped key -> server encrypted backup. Returns whether a passphrase unlock is
 * possible, or there is genuinely no key anywhere.
 *
 * A server backup is only detected here, not saved: it is written to this
 * device by unlockIdentity, after the passphrase has unwrapped it and the
 * ownership check has passed.
 */
export async function ensureUnlockedKey(userId: string): Promise<UnlockStatus> {
  if (getUnlockedKey()) return "ready";

  const cached = await loadUnwrappedKey(userId);
  if (cached) {
    setUnlockedKey(cached);
    return "ready";
  }

  if (await loadIdentity(userId)) return "needs-passphrase";
  return (await fetchKeyBackup()) ? "needs-passphrase" : "no-key";
}

/**
 * Unlock the private key with the passphrase (manual unlock gate): from the
 * key saved on this device, or else by restoring the server backup.
 */
export async function unlockIdentity(
  userId: string,
  username: string,
  password: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    let identity = await loadIdentity(userId);
    let privateKey: CryptoKey;
    if (identity) {
      privateKey = await unlockLocalIdentity(identity, password);
    } else {
      const restored = await restoreFromBackup(userId, username, password);
      if (!restored) {
        return {
          ok: false,
          error: "No key was found on this device or in a server backup.",
        };
      }
      ({ identity, privateKey } = restored);
    }
    setUnlockedKey(privateKey);
    await storeUnwrappedKey(userId, privateKey);
    await backfillBackup(identity);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not unlock.",
    };
  }
}

export async function logout(): Promise<void> {
  clearUnlockedKey();
  clearConversationKeys();
  await clearUnwrappedKeys();
  await postJson("/api/auth/logout", {});
}
