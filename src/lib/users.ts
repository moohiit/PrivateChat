import { db } from "./db";
import { ensureAuthVersionColumn } from "./account-auth";

/**
 * Account registry access: the `users` table (username, public key, passphrase
 * hash, profile) and `key_backups` (each account's private key, encrypted with
 * a key derived from its passphrase). No message content and no unwrapped
 * private key is stored.
 */

export type UserRow = {
  id: string;
  username: string;
  public_key: string;
  pwd_hash: string;
  created_at: number;
  display_name: string | null;
  avatar: string | null;
  /** 1 = pwd_hash hashes the passphrase (older accounts); 2 = it hashes the login secret. */
  auth_version?: number;
};

export type PublicUser = {
  userId: string;
  username: string;
  publicKey: string;
  displayName: string | null;
  avatar: string | null;
};

/** Public profile fields shown to peers (no key material). */
export type Profile = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
};

export function toPublicUser(row: UserRow): PublicUser {
  return {
    userId: row.id,
    username: row.username,
    publicKey: row.public_key,
    displayName: row.display_name ?? null,
    avatar: row.avatar ?? null,
  };
}

export function toProfile(row: UserRow): Profile {
  return {
    userId: row.id,
    username: row.username,
    displayName: row.display_name ?? null,
    avatar: row.avatar ?? null,
  };
}

export async function updateProfile(
  userId: string,
  input: { displayName: string | null; avatar: string | null },
): Promise<void> {
  await db.execute({
    sql: "UPDATE users SET display_name = ?, avatar = ? WHERE id = ?",
    args: [input.displayName, input.avatar, userId],
  });
}

export async function getUserByUsername(username: string): Promise<UserRow | null> {
  const res = await db.execute({
    sql: "SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1",
    args: [username],
  });
  return (res.rows[0] as unknown as UserRow) ?? null;
}

export async function getUserById(id: string): Promise<UserRow | null> {
  const res = await db.execute({
    sql: "SELECT * FROM users WHERE id = ? LIMIT 1",
    args: [id],
  });
  return (res.rows[0] as unknown as UserRow) ?? null;
}

export async function createUser(input: {
  id: string;
  username: string;
  publicKey: string;
  pwdHash: string;
  createdAt: number;
}): Promise<void> {
  // New accounts store the hash of the login secret (version 2).
  await ensureAuthVersionColumn();
  await db.execute({
    sql: "INSERT INTO users (id, username, public_key, pwd_hash, created_at, auth_version) VALUES (?, ?, ?, ?, ?, 2)",
    args: [input.id, input.username, input.publicKey, input.pwdHash, input.createdAt],
  });
}

/** Remove the account row and everything keyed to it in this database. */
export async function deleteUserRows(userId: string): Promise<void> {
  const statements = [
    { sql: "DELETE FROM key_backups WHERE user_id = ?", args: [userId] },
    { sql: "DELETE FROM users WHERE id = ?", args: [userId] },
  ];
  try {
    await db.execute({ sql: "DELETE FROM recovery_keys WHERE user_id = ?", args: [userId] });
  } catch {
    /* the table is created on first use; no table, no row */
  }
  await db.batch(statements, "write");
}

export type KeyBackup = { wrapped: string; salt: string; iv: string };

export async function createKeyBackup(
  userId: string,
  backup: KeyBackup,
): Promise<void> {
  await db.execute({
    sql: "INSERT OR REPLACE INTO key_backups (user_id, wrapped, salt, iv) VALUES (?, ?, ?, ?)",
    args: [userId, backup.wrapped, backup.salt, backup.iv],
  });
}

export async function getKeyBackup(userId: string): Promise<KeyBackup | null> {
  const res = await db.execute({
    sql: "SELECT wrapped, salt, iv FROM key_backups WHERE user_id = ? LIMIT 1",
    args: [userId],
  });
  const row = res.rows[0] as unknown as KeyBackup | undefined;
  return row ?? null;
}
