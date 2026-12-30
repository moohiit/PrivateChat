import { db } from "./db";
import { hashPassword, verifyLogin } from "./auth-hash";
import { deriveLoginSecret } from "./crypto/login-secret";
import type { UserRow } from "./users";

/**
 * Checking an account's secret. Server only.
 *
 * Accounts have an `auth_version`:
 *  - 1 (made before the login secret): pwd_hash is the Argon2id hash of the
 *    passphrase itself, so the passphrase has to be sent once more. When it
 *    checks out the account is upgraded on the spot to version 2.
 *  - 2: pwd_hash is the Argon2id hash of the login secret
 *    (src/lib/crypto/login-secret.ts); browsers send only that.
 *
 * Browsers from before this change send the passphrase; for a version 2
 * account the login secret is derived from it here, so those tabs keep working.
 */

export type Credentials = { loginSecret?: string; password?: string };
export type SecretCheck = "ok" | "wrong" | "needs-passphrase";

let columnReady: Promise<void> | null = null;

/** Adds users.auth_version on first use (SQLite has no ADD COLUMN IF NOT EXISTS). */
export function ensureAuthVersionColumn(): Promise<void> {
  columnReady ??= db
    .execute("ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1")
    .then(() => undefined)
    .catch((err) => {
      if (/duplicate column name/i.test(String(err?.message ?? err))) return;
      columnReady = null;
      throw err;
    });
  return columnReady;
}

/** The value to hash for a version 2 account: the login secret, sent or derived. */
async function secretFrom(creds: Credentials, username: string): Promise<string | undefined> {
  if (creds.loginSecret) return creds.loginSecret;
  if (creds.password) return deriveLoginSecret(creds.password, username);
  return undefined;
}

/**
 * Check `creds` against the account. With no account the same hashing is done
 * before answering "wrong", so timing does not reveal which usernames exist.
 */
export async function checkAccountSecret(user: UserRow | null, creds: Credentials): Promise<SecretCheck> {
  await ensureAuthVersionColumn();
  if (!user) {
    await verifyLogin(undefined, creds.loginSecret ?? creds.password ?? "");
    return "wrong";
  }
  if ((user.auth_version ?? 1) >= 2) {
    const secret = await secretFrom(creds, user.username);
    return (await verifyLogin(secret ? user.pwd_hash : undefined, secret ?? "")) ? "ok" : "wrong";
  }
  // Version 1: only the passphrase can be checked.
  if (!creds.password) {
    await verifyLogin(undefined, creds.loginSecret ?? "");
    return "needs-passphrase";
  }
  if (!(await verifyLogin(user.pwd_hash, creds.password))) return "wrong";
  const secret = await secretFrom(creds, user.username);
  await setLoginSecretHash(user.id, await hashPassword(secret!));
  return "ok";
}

/** Store the Argon2id hash of a login secret and mark the account version 2. */
export async function setLoginSecretHash(userId: string, hash: string): Promise<void> {
  await ensureAuthVersionColumn();
  await db.execute({
    sql: "UPDATE users SET pwd_hash = ?, auth_version = 2 WHERE id = ?",
    args: [hash, userId],
  });
}

/** For new hashes: the login secret, or one derived from a passphrase an older tab sent. */
export async function loginSecretFor(creds: Credentials, username: string): Promise<string> {
  const secret = await secretFrom(creds, username);
  if (!secret) throw new Error("no credentials");
  return secret;
}
