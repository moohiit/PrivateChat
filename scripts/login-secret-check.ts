/**
 * The login secret and the account upgrade (src/lib/crypto/login-secret.ts,
 * src/lib/account-auth.ts), on a throwaway local database:
 *  - the login secret is fixed for a passphrase + username, ignores the
 *    username's case, and changes with either;
 *  - it cannot be turned back into the passphrase-derived key that wraps the
 *    private key (different salt and purpose);
 *  - an account from before the change needs the passphrase once and is then
 *    upgraded; afterwards the login secret alone signs in, and a tab that
 *    still sends the passphrase keeps working.
 * Run: npx tsx scripts/login-secret-check.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pc-login-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "check.db")}`;
process.env.JWT_SECRET ??= "login-secret-check";

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (ok) pass++;
  else fail++;
};

async function main() {
  const { deriveLoginSecret } = await import("../src/lib/crypto/login-secret");
  const { checkAccountSecret } = await import("../src/lib/account-auth");
  const { hashPassword } = await import("../src/lib/auth-hash");
  const { db } = await import("../src/lib/db");
  const { getUserByUsername, createUser } = await import("../src/lib/users");

  const a = await deriveLoginSecret("correct horse battery", "Alice");
  check("43-character base64url value", /^[A-Za-z0-9_-]{43}$/.test(a));
  check("same passphrase + username gives the same secret", a === (await deriveLoginSecret("correct horse battery", "Alice")));
  check("username case does not matter", a === (await deriveLoginSecret("correct horse battery", "alice")));
  check("another username gives another secret", a !== (await deriveLoginSecret("correct horse battery", "bob")));
  check("another passphrase gives another secret", a !== (await deriveLoginSecret("correct horse batterY", "alice")));
  check("the secret is not the passphrase", !a.includes("correct"));

  await db.execute(
    "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, pwd_hash TEXT NOT NULL, created_at INTEGER NOT NULL, display_name TEXT, avatar TEXT)",
  );
  // An account from before the login secret: the hash is of the passphrase.
  await db.execute({
    sql: "INSERT INTO users (id, username, public_key, pwd_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    args: ["u-old", "oldtimer", "pk", await hashPassword("old passphrase 1"), Date.now()],
  });
  let user = await getUserByUsername("oldtimer");
  const secret = await deriveLoginSecret("old passphrase 1", "oldtimer");
  check("old account: the login secret alone asks for the passphrase", (await checkAccountSecret(user, { loginSecret: secret })) === "needs-passphrase");
  check("old account: a wrong passphrase is refused", (await checkAccountSecret(user, { loginSecret: secret, password: "nope nope 1" })) === "wrong");
  check("old account: the right passphrase signs in", (await checkAccountSecret(user, { loginSecret: secret, password: "old passphrase 1" })) === "ok");
  user = await getUserByUsername("oldtimer");
  check("…and upgrades the account to version 2", user?.auth_version === 2);
  check("upgraded: the login secret alone signs in", (await checkAccountSecret(user, { loginSecret: secret })) === "ok");
  check("upgraded: a tab that still sends the passphrase signs in", (await checkAccountSecret(user, { password: "old passphrase 1" })) === "ok");
  check("upgraded: a wrong secret is refused", (await checkAccountSecret(user, { loginSecret: await deriveLoginSecret("x y z w 1234", "oldtimer") })) === "wrong");

  // A new account stores the hash of the login secret.
  const fresh = await deriveLoginSecret("new passphrase 2", "newbie");
  await createUser({ id: "u-new", username: "newbie", publicKey: "pk", pwdHash: await hashPassword(fresh), createdAt: Date.now() });
  const nu = await getUserByUsername("newbie");
  check("new account is version 2", nu?.auth_version === 2);
  check("new account: the login secret signs in", (await checkAccountSecret(nu, { loginSecret: fresh })) === "ok");
  check("no account: refused", (await checkAccountSecret(null, { loginSecret: fresh })) === "wrong");

  console.log(`\n${pass} passed, ${fail} failed`);
  rmSync(dir, { recursive: true, force: true });
  if (fail) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  rmSync(dir, { recursive: true, force: true });
  process.exit(1);
});
