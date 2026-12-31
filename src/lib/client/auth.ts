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
import {
  generateRecoveryCode,
  normalizeRecoveryCode,
  recoveryAuthValue,
  unwrapWithRecoveryCode,
  wrapWithRecoveryCode,
} from "@/lib/crypto/recovery";
import type { WrappedPrivateKey } from "@/lib/crypto/keys";
import { deriveLoginSecret } from "@/lib/crypto/login-secret";

export type AuthResult = {
  userId: string;
  username: string;
};

const toBase64Blob = (w: WrappedPrivateKey) => ({
  wrapped: bytesToBase64(w.wrapped),
  salt: bytesToBase64(w.salt),
  iv: bytesToBase64(w.iv),
});

const fromBase64Blob = (b: { wrapped: string; salt: string; iv: string }): WrappedPrivateKey => ({
  wrapped: base64ToBytes(b.wrapped),
  salt: base64ToBytes(b.salt),
  iv: base64ToBytes(b.iv),
});

/** A recovery code and what the server needs to keep for it. */
async function makeRecovery(extractableKey: CryptoKey) {
  const code = generateRecoveryCode();
  return {
    code,
    body: {
      auth: await recoveryAuthValue(code),
      wrappedKey: toBase64Blob(await wrapWithRecoveryCode(extractableKey, code)),
    },
  };
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * POST with the login secret. An account from before the login secret answers
 * 409 once; the same request then goes again with the passphrase added, so the
 * server can check it one last time and upgrade the account.
 */
async function postWithUpgrade(
  url: string,
  body: Record<string, unknown>,
  legacy: Record<string, unknown>,
): Promise<Response> {
  const res = await postJson(url, body);
  if (res.status !== 409) return res;
  const data = await res.clone().json().catch(() => null);
  if (!data?.needsPassphrase) return res;
  return postJson(url, { ...body, ...legacy });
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
 * Unlock the key saved on this device. If the passphrase does not open it but
 * the server's backup does, the passphrase was changed on another device (or
 * reset with the recovery code): the local copy is replaced by the backup, as
 * long as the backup holds the same key pair.
 */
async function unlockOrRefresh(
  identity: StoredIdentity,
  username: string,
  password: string,
): Promise<{ identity: StoredIdentity; privateKey: CryptoKey }> {
  try {
    return { identity, privateKey: await unlockLocalIdentity(identity, password) };
  } catch (err) {
    if (!(err instanceof Error) || err.message !== LOCAL_UNWRAP_FAILED) throw err;
    let restored;
    try {
      restored = await restoreFromBackup(
        identity.userId,
        username,
        password,
        identity.publicKeyBase64,
      );
    } catch {
      throw err;
    }
    if (!restored) throw err;
    return restored;
  }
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
  expectPublicKey?: string,
): Promise<{ identity: StoredIdentity; privateKey: CryptoKey } | null> {
  const backup = await fetchKeyBackup();
  if (!backup) return null;
  // Replacing a key this device already has: it must be the same key pair,
  // or contacts' safety numbers would silently stop matching.
  if (expectPublicKey && backup.publicKey !== expectPublicKey) {
    throw new Error(MISMATCH_BACKUP);
  }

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
 * key and the login secret (derived from the passphrase; the server hashes it
 * for sign-in). The passphrase and the unwrapped private key are never sent,
 * and the login secret cannot unwrap the key backup.
 */
export async function signup(
  username: string,
  password: string,
): Promise<AuthResult & { recoveryCode: string }> {
  const keyPair = await generateIdentityKeyPair();
  const publicKeyBase64 = await exportPublicKeyBase64(keyPair.publicKey);
  const wrapped = await wrapPrivateKey(keyPair.privateKey, password);
  // A second copy of the key, locked with a recovery code the person keeps,
  // is what lets them back in if they forget the passphrase.
  const recovery = await makeRecovery(keyPair.privateKey);

  const res = await postJson("/api/auth/signup", {
    username,
    loginSecret: await deriveLoginSecret(password, username),
    publicKey: publicKeyBase64,
    wrappedKey: toBase64Blob(wrapped),
    recovery: recovery.body,
  });
  if (!res.ok) throw new Error(await errorMessage(res));

  const { userId } = (await res.json()) as AuthResult;

  await saveIdentity({ userId, username, publicKeyBase64, ...wrapped });

  // Use the non-extractable unwrapped key everywhere (cache survives reloads).
  const privateKey = await unwrapPrivateKey(wrapped, password);
  setUnlockedKey(privateKey);
  await storeUnwrappedKey(userId, privateKey);
  return { userId, username, recoveryCode: recovery.code };
}

/**
 * Login: authenticate with the login secret derived from the passphrase (the
 * server checks it against its Argon2id hash; the passphrase stays here),
 * then unlock the private key. If this device has no local key (new
 * device/browser), restore it from the server's encrypted backup: unwrap with
 * the passphrase, check the public key belongs to it, and only then save it.
 * An account from before the login secret sends the passphrase one last time.
 */
export async function login(
  username: string,
  password: string,
): Promise<AuthResult & { hasLocalKey: boolean }> {
  const loginSecret = await deriveLoginSecret(password, username);
  const res = await postWithUpgrade("/api/auth/login", { username, loginSecret }, { password });
  if (!res.ok) throw new Error(await errorMessage(res));

  const { userId } = (await res.json()) as AuthResult;

  let identity = await loadIdentity(userId);
  let privateKey: CryptoKey;
  if (identity) {
    ({ identity, privateKey } = await unlockOrRefresh(identity, username, password));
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
      ({ identity, privateKey } = await unlockOrRefresh(identity, username, password));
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

/* ------------------------- passphrase and recovery ------------------------ */

/**
 * The private key in a form that can be locked again (extractable), opened
 * with the passphrase: from this device, or else from the server backup.
 * It is checked against the public key it belongs to and only used briefly.
 */
async function extractableKey(
  userId: string,
  password: string,
): Promise<{ privateKey: CryptoKey; publicKey: string }> {
  const identity = await loadIdentity(userId);
  let source: WrappedPrivateKey;
  let publicKey: string;
  if (identity) {
    source = getWrappedKey(identity);
    publicKey = identity.publicKeyBase64;
  } else {
    const backup = await fetchKeyBackup();
    if (!backup) throw new Error("No key was found on this device or in a server backup.");
    source = fromBase64Blob(backup);
    publicKey = backup.publicKey;
  }
  let privateKey: CryptoKey;
  try {
    privateKey = await unwrapPrivateKey(source, password, { extractable: true });
  } catch {
    // The copy on this device may be locked with an older passphrase.
    const backup = identity ? await fetchKeyBackup() : null;
    if (!backup || backup.publicKey !== publicKey) throw new Error("Wrong passphrase.");
    try {
      privateKey = await unwrapPrivateKey(fromBase64Blob(backup), password, {
        extractable: true,
      });
    } catch {
      throw new Error("Wrong passphrase.");
    }
  }
  if (!(await publicKeyMatchesPrivateKey(privateKey, publicKey))) {
    throw new Error(MISMATCH_LOCAL);
  }
  return { privateKey, publicKey };
}

/** Whether the signed-in account has a recovery code. */
export async function recoveryStatus(): Promise<{ enabled: boolean; createdAt: number | null }> {
  const res = await fetch("/api/auth/recovery", { cache: "no-store" });
  if (!res.ok) throw new Error(await errorMessage(res));
  return res.json();
}

/**
 * Make a new recovery code for the signed-in account (replacing any old one,
 * which stops working). Needs the passphrase. Returns the code to show once.
 */
export async function createRecoveryCode(
  userId: string,
  username: string,
  password: string,
): Promise<string> {
  const { privateKey } = await extractableKey(userId, password);
  const recovery = await makeRecovery(privateKey);
  const loginSecret = await deriveLoginSecret(password, username);
  const res = await postWithUpgrade("/api/auth/recovery", { loginSecret, ...recovery.body }, { password });
  if (!res.ok) {
    throw new Error(res.status === 401 ? "Wrong passphrase." : await errorMessage(res));
  }
  return recovery.code;
}

/** Change the passphrase while signed in; the key is kept. */
export async function changePassphrase(
  userId: string,
  username: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const { privateKey, publicKey } = await extractableKey(userId, currentPassword);
  const wrapped = await wrapPrivateKey(privateKey, newPassword);
  const res = await postWithUpgrade(
    "/api/auth/passphrase",
    {
      currentLoginSecret: await deriveLoginSecret(currentPassword, username),
      loginSecret: await deriveLoginSecret(newPassword, username),
      wrappedKey: toBase64Blob(wrapped),
    },
    { currentPassword },
  );
  if (!res.ok) throw new Error(await errorMessage(res));
  await saveIdentity({ userId, username, publicKeyBase64: publicKey, ...wrapped });
}

/**
 * Change the @username. The login secret is salted with the username, so the
 * passphrase is needed to make the one for the new name; the key and its
 * backup are not touched. The server answers with a session for the new name.
 */
export async function changeUsername(
  userId: string,
  username: string,
  newUsername: string,
  password: string,
): Promise<string> {
  const res = await postWithUpgrade(
    "/api/users/username",
    {
      username: newUsername,
      currentLoginSecret: await deriveLoginSecret(password, username),
      loginSecret: await deriveLoginSecret(password, newUsername),
    },
    { currentPassword: password },
  );
  if (!res.ok) throw new Error(await errorMessage(res));
  const { username: saved } = (await res.json()) as { username: string };
  const identity = await loadIdentity(userId);
  if (identity) await saveIdentity({ ...identity, username: saved });
  return saved;
}

const RECOVERY_NO_MATCH = "That username and recovery code don't match.";

/**
 * Forgot passphrase: open the recovery copy of the key with the code, lock it
 * with a new passphrase, and sign in. The key pair stays the same, so
 * contacts see no key change and saved history stays readable.
 */
export async function recoverAccount(
  username: string,
  code: string,
  newPassword: string,
): Promise<AuthResult> {
  if (!normalizeRecoveryCode(code)) {
    throw new Error("That is not a complete recovery code. It has 25 letters and digits.");
  }
  const auth = await recoveryAuthValue(code);

  const start = await postJson("/api/auth/recovery/start", { username, auth });
  if (!start.ok) throw new Error(await errorMessage(start));
  const found = (await start.json()) as {
    userId: string;
    username: string;
    publicKey: string;
    recovery: { wrapped: string; salt: string; iv: string };
  };

  let privateKey: CryptoKey;
  try {
    privateKey = await unwrapWithRecoveryCode(fromBase64Blob(found.recovery), code);
  } catch {
    throw new Error(RECOVERY_NO_MATCH);
  }
  // The key must belong to the account's public key, and, if this device
  // already knows the account, to the public key it knows.
  if (!(await publicKeyMatchesPrivateKey(privateKey, found.publicKey))) {
    throw new Error(MISMATCH_BACKUP);
  }
  const known = await loadIdentity(found.userId);
  if (known && known.publicKeyBase64 !== found.publicKey) {
    throw new Error(MISMATCH_BACKUP);
  }

  const wrapped = await wrapPrivateKey(privateKey, newPassword);
  const done = await postJson("/api/auth/recovery/complete", {
    username,
    auth,
    loginSecret: await deriveLoginSecret(newPassword, found.username),
    wrappedKey: toBase64Blob(wrapped),
  });
  if (!done.ok) throw new Error(await errorMessage(done));

  await saveIdentity({
    userId: found.userId,
    username: found.username,
    publicKeyBase64: found.publicKey,
    ...wrapped,
  });
  const unlocked = await unwrapPrivateKey(wrapped, newPassword);
  setUnlockedKey(unlocked);
  await storeUnwrappedKey(found.userId, unlocked);
  return { userId: found.userId, username: found.username };
}

/**
 * Delete the account. The passphrase is checked by the server through its
 * login secret; then the chat server erases the account's chats (for the
 * other people too), stored messages and media, and the account is removed.
 * This device forgets its keys afterwards.
 */
export async function deleteAccount(username: string, password: string): Promise<void> {
  const loginSecret = await deriveLoginSecret(password, username);
  const send = (body: Record<string, unknown>) =>
    fetch("/api/auth/account", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  let res = await send({ loginSecret });
  if (res.status === 409) res = await send({ loginSecret, password });
  if (!res.ok) throw new Error(res.status === 401 ? "Wrong passphrase." : await errorMessage(res));
  clearUnlockedKey();
  clearConversationKeys();
  await clearUnwrappedKeys();
}
