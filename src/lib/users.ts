import { db } from "./db";
import { deleteVerificationRowsFor } from "./verification";
import { ensureAuthVersionColumn } from "./account-auth";
import { aboutAllowance, isGender, type Gender } from "./profile-fields";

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
  /** 1 = others see the date of birth (and, while show_gender is unset, the gender). */
  show_personal?: number | null;
  /** 1 = others see the gender; null = follow show_personal (accounts from before it was separate). */
  show_gender?: number | null;
  about?: string | null;
  /** JSON list of the times (ms) the About text changed, for the daily limit. */
  about_edits?: string | null;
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
 * for others only when the account chose to show each; `showDob` and `showGender` are sent
 * only to the account itself.
 */
export type Profile = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  dob: string | null;
  gender: Gender | null;
  /** What they wrote about themselves; everyone signed in can read it. */
  about: string | null;
  showDob?: boolean;
  showGender?: boolean;
  /** Own profile only: About edits left in the current 24 hours, and when the next one is allowed if none are. */
  aboutEditsLeft?: number;
  aboutRetryAt?: number | null;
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
  const dobShown = row.show_personal === 1;
  const genderShown = (row.show_gender ?? row.show_personal) === 1;
  const profile: Profile = {
    userId: row.id,
    username: row.username,
    displayName: row.display_name ?? null,
    avatar: row.avatar ?? null,
    dob: self || dobShown ? (row.dob ?? null) : null,
    gender: (self || genderShown) && isGender(row.gender) ? row.gender : null,
    about: row.about ?? null,
  };
  if (self) {
    profile.showDob = dobShown;
    profile.showGender = genderShown;
    const allowance = aboutAllowance(parseEdits(row.about_edits), Date.now());
    profile.aboutEditsLeft = allowance.remaining;
    profile.aboutRetryAt = allowance.retryAt;
  }
  return profile;
}

let personalReady: Promise<void> | null = null;

/** Adds users.dob, gender, show_personal, show_gender and the About columns on first use (SQLite has no ADD COLUMN IF NOT EXISTS). */
export function ensurePersonalColumns(): Promise<void> {
  personalReady ??= (async () => {
    for (const sql of [
      "ALTER TABLE users ADD COLUMN dob TEXT",
      "ALTER TABLE users ADD COLUMN gender TEXT",
      "ALTER TABLE users ADD COLUMN show_personal INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE users ADD COLUMN show_gender INTEGER",
      "ALTER TABLE users ADD COLUMN about TEXT",
      "ALTER TABLE users ADD COLUMN about_edits TEXT",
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

function parseEdits(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((t): t is number => typeof t === "number") : [];
  } catch {
    return [];
  }
}

export type AboutSave =
  | { ok: true; about: string | null; remaining: number; retryAt: number | null }
  | { ok: false; retryAt: number };

/**
 * Change the About text, at most ABOUT_EDITS_PER_DAY times in any 24 hours.
 * Saving the same text again does not count. The write only lands if no
 * other save changed the list of edits meanwhile, so two tabs cannot both
 * take the last one.
 */
export async function saveAbout(userId: string, about: string | null, now = Date.now()): Promise<AboutSave> {
  await ensurePersonalColumns();
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await db.execute({
      sql: "SELECT about, about_edits FROM users WHERE id = ? LIMIT 1",
      args: [userId],
    });
    const row = res.rows[0] as unknown as { about: string | null; about_edits: string | null } | undefined;
    if (!row) throw new Error("no such user");
    const { recent, remaining } = aboutAllowance(parseEdits(row.about_edits), now);
    if ((row.about ?? null) === about) {
      return { ok: true, about, remaining, retryAt: remaining > 0 ? null : aboutAllowance(recent, now).retryAt };
    }
    if (remaining === 0) return { ok: false, retryAt: aboutAllowance(recent, now).retryAt! };
    const next = [...recent, now];
    const update = await db.execute({
      sql: "UPDATE users SET about = ?, about_edits = ? WHERE id = ? AND about_edits IS ?",
      args: [about, JSON.stringify(next), userId, row.about_edits],
    });
    if (update.rowsAffected === 1) {
      const after = aboutAllowance(next, now);
      return { ok: true, about, remaining: after.remaining, retryAt: after.retryAt };
    }
  }
  throw new Error("about save kept colliding");
}

export async function updatePersonal(
  userId: string,
  input: { dob: string | null; gender: Gender | null; showDob: boolean; showGender: boolean },
): Promise<void> {
  await ensurePersonalColumns();
  await db.execute({
    sql: "UPDATE users SET dob = ?, gender = ?, show_personal = ?, show_gender = ? WHERE id = ?",
    args: [input.dob, input.gender, input.showDob ? 1 : 0, input.showGender ? 1 : 0, userId],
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
  try {
    await deleteVerificationRowsFor(userId);
  } catch {
    /* the verification tables are created on first use too */
  }
  await db.batch(statements, "write");
}

export type KeyBackup = { wrapped: string; salt: string; iv: string };

/**
 * Store an account's first key backup. It never replaces one: a session alone
 * must not be able to swap the backup (a copied cookie could otherwise lock the
 * owner out of every new device). Replacing goes through replacePassphrase,
 * which needs the current passphrase or the recovery code. Resolves to false
 * when a backup already exists.
 */
export async function createKeyBackup(
  userId: string,
  backup: KeyBackup,
): Promise<boolean> {
  const res = await db.execute({
    sql: "INSERT INTO key_backups (user_id, wrapped, salt, iv) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO NOTHING",
    args: [userId, backup.wrapped, backup.salt, backup.iv],
  });
  return res.rowsAffected > 0;
}

export async function getKeyBackup(userId: string): Promise<KeyBackup | null> {
  const res = await db.execute({
    sql: "SELECT wrapped, salt, iv FROM key_backups WHERE user_id = ? LIMIT 1",
    args: [userId],
  });
  const row = res.rows[0] as unknown as KeyBackup | undefined;
  return row ?? null;
}
