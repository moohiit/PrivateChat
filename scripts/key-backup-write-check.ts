/**
 * Key backup writes, standalone (a throwaway database file, no server). The
 * backfill route stores a backup only when the account has none: a session
 * alone must never replace it, or a copied cookie could swap in junk and lock
 * the owner out of every new device. Replacing stays possible through
 * replacePassphrase, which the passphrase and recovery routes call after
 * checking the passphrase or the recovery code.
 * Run: npx tsx scripts/key-backup-write-check.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pc-keybackup-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "check.db")}`;
process.env.TURSO_AUTH_TOKEN = "";

async function main() {
  const { db } = await import("../src/lib/db");
  const { createKeyBackup, getKeyBackup } = await import("../src/lib/users");
  const { replacePassphrase } = await import("../src/lib/recovery");

  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  await db.batch(
    [
      "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, pwd_hash TEXT NOT NULL, created_at INTEGER NOT NULL)",
      "CREATE TABLE key_backups (user_id TEXT PRIMARY KEY REFERENCES users(id), wrapped TEXT NOT NULL, salt TEXT NOT NULL, iv TEXT NOT NULL)",
      "INSERT INTO users (id, username, public_key, pwd_hash, created_at) VALUES ('u1', 'asha', 'PK', 'H', 0)",
    ],
    "write",
  );

  const real = { wrapped: "real-wrapped", salt: "real-salt", iv: "real-iv" };
  const junk = { wrapped: "junk", salt: "junk", iv: "junk" };

  check("the first backup is stored", (await createKeyBackup("u1", real)) === true);
  check("a second write is refused", (await createKeyBackup("u1", junk)) === false);
  check("the stored backup is unchanged", (await getKeyBackup("u1"))?.wrapped === "real-wrapped");

  await replacePassphrase("u1", "new-hash", { wrapped: "rewrapped", salt: "s2", iv: "i2" });
  check(
    "a passphrase change (checked by its route) still replaces it",
    (await getKeyBackup("u1"))?.wrapped === "rewrapped",
  );

  db.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  rmSync(dir, { recursive: true, force: true });
  process.exit(1);
});
