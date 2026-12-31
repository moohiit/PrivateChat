import { db } from "./db";
import { ensureAuthVersionColumn } from "./account-auth";
import { isGender, type Gender } from "./profile-fields";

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
  /** Absent until the columns exist (see ensurePersonalColumns). */
  dob?: string | null;
  gender?: string | null;
  show_personal?: number | null;
};



export type PublicUser = {
  userId: string;
  username: string;
  publicKey: string;
  displayName: string | null;
  avatar: string | null;
};

/**
 * Profile fields (no key material). Date of birth and gender are filled in
 * for others only when the account chose to show them; `showPersonal` is sent
 * only to the account itself.
 */
export type Profile = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  dob: string | null;
  gender: Gender | null;
  showPersonal?: boolean;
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

export function toProfile(row: UserRow, self = false): Profile {
  const shown = self || row.show_personal === 1;
  const profile: Profile = {
    userId: row.id,
    username: row.username,
    displayName: row.display_name ?? null,
    avatar: row.avatar ?? null,
    dob: shown ? (row.dob ?? null) : null,
    gender: shown && isGender(row.gender) ? row.gender : null,
  };
  if (self) profile.showPersonal = row.show_personal === 1;
  return profile;
}

let personalReady: Promise<void> | null = null;

/** Adds users.dob, gender and show_personal on first use (SQLite has no ADD COLUMN IF NOT EXISTS). */
export function ensurePersonalColumns(): Promise<void> {
  personalReady ??= (async () => {
    for (const sql of [
      "ALTER TABLE users ADD COLUMN dob TEXT",
      "ALTER TABLE users ADD COLUMN gender TEXT",
      "ALTER TABLE users ADD COLUMN show_personal INTEGER NOT NULL DEFAULT 0",
    ]) {
      try {
        await db.execute(sql);
      } catch (err) {
        if (!/duplicate column name/i.test(String((err as Error)?.message ?? err))) throw err;
      }
    }
  })().catch((err) => {
    personalReady = null;
    throw err;
  });
  return personalReady;
}

export async function updatePersonal(
  userId: string,
  input: { dob: string | null; gender: Gender | null; showPersonal: boolean },
): Promise<void> {
  await ensurePersonalColumns();
  await db.execute({
    sql: "UPDATE users SET dob = ?, gender = ?, show_personal = ? WHERE id = ?",
    args: [input.dob, input.gender, input.showPersonal ? 1 : 0, userId],
  });
}

/**
 * Change the @username. The login secret is salted with the username, so the
 * hash of the new login secret goes in with it. Throws on the unique index
 * when someone else has the name.
 */
export async function renameUser(userId: string, username: string, pwdHash: string): Promise<void> {
  await db.execute({
    sql: "UPDATE users SET username = ?, pwd_hash = ?, auth_version = 2 WHERE id = ?",
    args: [username, pwdHash, userId],
  });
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
