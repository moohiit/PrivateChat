import { db } from "./db";
import { ensureAuthVersionColumn } from "./account-auth";
import type { KeyBackup } from "./users";

/**
 * Server side of recovery codes (the browser side is src/lib/crypto/recovery.ts).
 * One row per account: the recovery copy of the private key, locked in the
 * browser, and the Argon2id hash of the code's auth value. Server only.
 */

export type RecoveryRow = KeyBackup & { auth_hash: string; created_at: number };

let tableReady: Promise<void> | null = null;

/**
 * The table is created on first use, so a deploy does not depend on someone
 * remembering to run `npm run migrate` first. Same statement as schema.sql.
 */
function ensureTable(): Promise<void> {
  tableReady ??= db
    .execute(
      `CREATE TABLE IF NOT EXISTS recovery_keys (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        auth_hash TEXT NOT NULL,
        wrapped TEXT NOT NULL,
        salt TEXT NOT NULL,
        iv TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
    )
    .then(() => undefined)
    .catch((err) => {
      tableReady = null; // try again next time
      throw err;
    });
  return tableReady;
}

export async function saveRecovery(
  userId: string,
  authHash: string,
  copy: KeyBackup,
): Promise<void> {
  await ensureTable();
  await db.execute({
    sql: "INSERT OR REPLACE INTO recovery_keys (user_id, auth_hash, wrapped, salt, iv, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: [userId, authHash, copy.wrapped, copy.salt, copy.iv, Date.now()],
  });
}

export async function getRecovery(userId: string): Promise<RecoveryRow | null> {
  await ensureTable();
  const res = await db.execute({
    sql: "SELECT auth_hash, wrapped, salt, iv, created_at FROM recovery_keys WHERE user_id = ? LIMIT 1",
    args: [userId],
  });
  return (res.rows[0] as unknown as RecoveryRow) ?? null;
}

/**
 * A new passphrase and the key backup locked with it, written together, so a
 * failure cannot leave the passphrase changed but the backup still locked
 * with the old one.
 */
export async function replacePassphrase(
  userId: string,
  pwdHash: string,
  backup: KeyBackup,
): Promise<void> {
  await ensureAuthVersionColumn();
  await db.batch(
    [
      // pwdHash is always the hash of a login secret now (version 2).
      { sql: "UPDATE users SET pwd_hash = ?, auth_version = 2 WHERE id = ?", args: [pwdHash, userId] },
      {
        sql: "INSERT OR REPLACE INTO key_backups (user_id, wrapped, salt, iv) VALUES (?, ?, ?, ?)",
        args: [userId, backup.wrapped, backup.salt, backup.iv],
      },
    ],
    "write",
  );
}
